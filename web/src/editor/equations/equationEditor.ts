import { isolateHistory, undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { MathfieldElement } from 'mathlive'
import { createElement } from 'react'
import 'katex/dist/katex.min.css'
import 'mathlive/static.css'
import { forInputMethod } from '../../ui/inputMethod'
import { shortcutLetter } from '../../ui/shortcuts'
import { compile } from '../render/compile'
import { hasGap, isBlank, leaveEquation, rewrite, showTools } from './equation'
import { countGaps, fillGaps, fits, fromField, readable, toField, withMacros } from './equationLatex'
import { EquationTools } from './EquationTools'
import type { EquationDescription, Point } from './equationWidget'
import { formula } from './formula'
import { inCell, openEquation } from '../text/presentation'
import { renderNow, unmount } from '../parts/reactWidget'
import { appBars } from '../parts/toolbar'

// MathLive would load its own copy of the fonts that KaTeX has, and play a sound
// for every key.
MathfieldElement.fontsDirectory = null
MathfieldElement.soundsDirectory = null

export type Resize = 'addRowAfter' | 'addColumnAfter' | 'removeRow' | 'removeColumn'

/** What the toolbar shows. */
export interface ToolState {
  /** Whether the equation is being written as LaTeX. */
  latex: boolean
  /** Whether the field can show it as a formula. */
  visual: boolean
  /** Whether words are being typed, and not math. */
  words: boolean
  /** Whether there is a matrix to change the size of. */
  matrix: boolean
}

interface Options extends Pick<EquationDescription, 'kind' | 'source'> {
  view: EditorView
  host: HTMLElement
  /** Whether it was just put into the note. */
  isNew: boolean
  /** Where the equation was clicked. */
  point?: Point
  dark: boolean
}

/**
 * Edits the open equation. It is a formula field, or a box with its LaTeX for
 * those who prefer that and for what the field can't show. Every edit goes into
 * the note at once.
 */
export class EquationEditor {
  private source: string
  private field?: MathfieldElement
  private box?: HTMLTextAreaElement
  private state: ToolState = { latex: false, visual: true, words: false, matrix: false }
  private readonly listeners = new Set<() => void>()
  private readonly closing = new AbortController()
  private drawing = new AbortController()
  // Whether the note is changing because of an edit here.
  private writing = false
  // Empty parts of the formula that have no box.
  private gaps = 0
  // What the field made of the LaTeX of the note when it opened, and that LaTeX.
  private opened = { field: '', note: '' }
  // Whether the next edit here belongs to the last change of the note.
  private continues: boolean

  constructor(private readonly options: Options) {
    const { view, point } = options
    this.source = options.source
    // Undo then takes a new equation away, and not only what was written in it.
    this.continues = options.isNew && isBlank(options.source)
    this.open(point)
    view.dispatch({
      effects: showTools.of({
        pos: view.state.facet(openEquation)?.from ?? 0,
        above: false,
        create: () => {
          const dom = document.createElement('div')
          dom.className = 'folio-edit-tools'
          renderNow(dom, createElement(EquationTools, { editor: this }))
          return {
            dom,
            offset: { x: 0, y: 6 },
            // CodeMirror wouldn't make it small again after a menu closes.
            resize: false,
            getCoords: () => this.place(dom),
            destroy: () => unmount(dom),
          }
        },
      }),
    })
    // The keyboard of a phone takes a half of the page when it opens.
    const observer = new ResizeObserver(this.keepInView)
    observer.observe(view.scrollDOM)
    this.closing.signal.addEventListener('abort', () => observer.disconnect())
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  readonly getState = () => this.state

  destroy() {
    this.closing.abort()
    this.drawing.abort()
  }

  /** Shows what the note says now, after a change that wasn't made here. */
  receive(source: string) {
    if (source === this.source) return
    this.source = source
    if (this.writing) return
    this.continues = false
    // The field keeps too much of what it had before to be used again.
    this.open()
  }

  /**
   * Writes text at the caret as if it was typed. A line break is Enter, which leaves
   * the equation, and what follows it goes to the note.
   */
  type(text: string) {
    const { field, box } = this
    const [typed, ...after] = text.split('\n')
    if (box) {
      box.setRangeText(typed, box.selectionStart, box.selectionEnd, 'end')
      this.writeBox()
    } else for (const key of typed) field?.executeCommand(['typedText', key, { simulateKeystroke: true }])
    if (!after.length) return this.writeField()
    this.leave()
    const { view } = this.options
    const rest = after.join('\n')
    if (rest) view.dispatch({ ...view.state.replaceSelection(rest), userEvent: 'input.type' })
  }

  /** Puts a part of a formula at the caret, around what is selected. */
  insert(latex: string) {
    const { field, box } = this
    if (box) {
      const { selectionStart, selectionEnd, value } = box
      const [before, ...rest] = latex
        .replace('#@', () => value.slice(selectionStart, selectionEnd) || '#?')
        .split('#?')
      box.setRangeText(before + rest.join(''), selectionStart, selectionEnd, 'end')
      if (rest.length) box.selectionStart = box.selectionEnd = selectionStart + before.length
      this.writeBox()
      return box.focus()
    }
    if (!field) return
    if (latex.startsWith('\\text{')) {
      // Words are typed as they are, until the button is pressed again.
      field.focus()
      field.executeCommand(['switchMode', field.mode === 'text' ? 'math' : 'text'])
      return
    }
    // Nothing can have two powers. This goes to the one that is there, as typing `^`
    // does.
    const script = /^#@([_^])\{#\?\}$/.exec(latex)?.[1]
    if (script && hasScript(field, script)) {
      field.focus()
      field.executeCommand(script === '^' ? 'moveToSuperscript' : 'moveToSubscript')
      return this.writeField()
    }
    const gaps = /#[@?]/.test(latex)
    field.insert(latex, { focus: true, selectionMode: gaps ? 'placeholder' : 'after', format: 'latex' })
    this.writeField()
  }

  resize(command: Resize) {
    const { field } = this
    if (!field) return
    resizeMatrix(field, command)
    this.writeField()
    field.focus()
  }

  /** Changes between the formula and its LaTeX. */
  toggleLatex() {
    if (this.box) this.openField()
    else this.openBox()
    this.focus()
  }

  private set(change: Partial<ToolState>) {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }

  private open(point?: Point) {
    const { latex } = this.state
    this.openField()
    if (latex || !this.state.visual) this.openBox()
    this.focus(point)
  }

  private openField() {
    const { host, kind } = this.options
    const field = new MathfieldElement()
    this.drawing.abort()
    this.box = undefined
    this.field = field
    host.replaceChildren(field)
    field.menuItems = []
    field.mathVirtualKeyboardPolicy = 'manual'
    field.popoverPolicy = 'off'
    field.smartFence = true
    field.onScrollIntoView = this.keepInView
    field.defaultMode = kind === 'math' ? 'math' : 'inline-math'
    field.macros = withMacros(field.macros)
    field.inlineShortcuts = readable(field.inlineShortcuts)
    field.onExport = (_, latex) => `$${fromField(latex)}$`
    field.setAttribute('aria-label', 'Equation')
    // MathLive hides the keyboard of a phone, which is the one to type on here.
    const sink = sinkOf(field)
    sink?.setAttribute('inputmode', 'text')
    field.setValue(toField(this.source), { mode: 'math', silenceNotifications: true })
    this.opened = { field: fromField(field.value), note: this.source }
    this.gaps = countGaps(field.value)
    this.set({
      latex: false,
      visual: fits(this.source, field.macros),
      words: false,
      matrix: this.hasMatrix(),
    })

    const { signal } = this.closing
    field.addEventListener('keydown', (event) => this.press(event, field), { capture: true, signal })
    field.addEventListener(
      'input',
      (event) => {
        this.boxGap(field, event.inputType)
        this.writeField()
      },
      { signal },
    )
    // A new power is only reported as a move of the caret. Edits are reported before
    // this runs.
    field.addEventListener(
      'selection-change',
      () => setTimeout(() => signal.aborted || this.field !== field || this.boxGap(field)),
      { signal },
    )
    // Leaving the field by any other way than its keys.
    field.addEventListener('blur', () => this.writeField(), { signal })
    // The keyboard of a phone doesn't tell which key it was, and MathLive then
    // takes a slash for a plain character.
    field.shadowRoot?.addEventListener(
      'input',
      (event) => {
        if ((event as InputEvent).data !== '/' || field.mode !== 'math') return
        event.stopPropagation()
        if (sink) sink.textContent = ''
        this.insert('\\frac{#@}{#?}')
      },
      { capture: true, signal },
    )
    field.addEventListener('mode-change', () => this.set({ words: field.mode === 'text' }), { signal })
    field.addEventListener(
      'move-out',
      (event) => {
        event.preventDefault()
        const before = /^(?:backward|upward)$/.test(event.detail.direction)
        // The field still works on the key that was pressed.
        queueMicrotask(() => signal.aborted || this.leave(before))
      },
      { signal },
    )
  }

  private openBox() {
    const { host } = this.options
    const picture = document.createElement('span')
    picture.className = 'folio-equation-picture'
    const box = document.createElement('textarea')
    box.className = 'folio-equation-latex'
    box.value = isBlank(this.source) ? '' : this.source
    box.placeholder = 'LaTeX'
    box.rows = 1
    box.spellcheck = false
    box.autocapitalize = 'off'
    box.autocomplete = 'off'
    box.setAttribute('aria-label', 'LaTeX')
    this.field = undefined
    this.box = box
    host.replaceChildren(picture, box)
    this.set({ latex: true, words: false, matrix: false })
    this.draw()

    const { signal } = this.closing
    box.addEventListener('input', () => this.writeBox(), { signal })
    box.addEventListener(
      'keydown',
      (event) => {
        if (forInputMethod(event) || (event.key !== 'Escape' && (event.key !== 'Enter' || event.shiftKey)))
          return
        event.preventDefault()
        event.stopPropagation()
        this.leave()
      },
      { signal },
    )
  }

  private focus(point?: Point) {
    const { field, box } = this
    if (box) {
      box.focus({ preventScroll: true })
      box.selectionStart = box.selectionEnd = box.value.length
    }
    if (!field) return
    // MathLive waits a moment before it takes the focus. CodeMirror could find the
    // caret beside the equation until then and close it, and a phone wouldn't show
    // its keyboard.
    sinkOf(field)?.focus({ preventScroll: true })
    field.focus()
    if (hasGap(this.source)) {
      field.position = 0
      field.executeCommand('moveToNextPlaceholder')
    } else field.position = point ? field.getOffsetFromPoint(point.x, point.y) : field.lastOffset
  }

  // Puts a box in the empty part at the caret: a new power, or a part whose last
  // character was deleted. Deleting the box deletes what the part belongs to. The
  // step without a box is left out of undo.
  private boxGap(field: MathfieldElement, change = '') {
    if (field.mode !== 'math') return
    if (countGaps(field.value) > this.gaps) {
      if (change === 'historyUndo') field.executeCommand('undo')
      else if (change === 'historyRedo') field.executeCommand('redo')
      else if (fromField(field.value) === this.source) field.executeCommand('deleteBackward')
      else if (!change.startsWith('insert'))
        field.insert('\\placeholder{}', { format: 'latex', selectionMode: 'item' })
    }
    this.gaps = countGaps(field.value)
  }

  private hasMatrix() {
    return /\\begin\{/.test(this.source)
  }

  private press(event: KeyboardEvent, field: MathfieldElement) {
    // A command that is being typed after a backslash ends with these keys.
    if (forInputMethod(event) || field.mode === 'latex') return
    const { key } = event
    if ((key === 'ArrowUp' || key === 'ArrowDown') && !event.shiftKey) return leaveStart(field)
    const undoes = shortcutLetter(event) === 'z' && (event.metaKey || event.ctrlKey) && !event.shiftKey
    if (key !== 'Enter' && key !== 'Escape' && !(undoes && !field.canUndo())) return
    event.preventDefault()
    event.stopPropagation()
    this.leave()
    // What came before the equation was opened is up to the note. An empty one is
    // gone now.
    if (undoes && !isBlank(this.source)) undo(this.options.view)
  }

  private writeField() {
    if (!this.field) return
    const { opened } = this
    const latex = fromField(this.field.value)
    // The field writes most formulas in its own way. The note keeps its LaTeX until there is
    // another formula, and gets it again when that is taken back.
    if (latex !== opened.field) this.write(latex)
    else if (this.source !== opened.note) this.write(opened.note)
    this.set({ matrix: this.hasMatrix() })
  }

  private writeBox() {
    this.write(fillGaps(this.box!.value))
    this.draw()
  }

  // Everything that is written while the equation is open is one step to undo.
  private write(latex: string) {
    const { view } = this.options
    const open = view.state.facet(openEquation)
    const changes = open && rewrite(view.state.doc, open, latex)
    if (!changes) return
    this.writing = true
    try {
      view.dispatch({
        changes,
        // The rules for typing in the note are not for LaTeX.
        filter: false,
        userEvent: this.continues ? 'input.type.compose' : 'input',
        annotations: this.continues ? undefined : isolateHistory.of('before'),
      })
    } finally {
      this.writing = false
    }
    this.continues = true
  }

  // Draws the formula above its LaTeX. It stays as it was while that has a mistake.
  private draw() {
    const { host, kind, dark } = this.options
    const { box, source } = this
    this.drawing.abort()
    this.drawing = new AbortController()
    const { signal } = this.drawing
    compile(kind, source, signal, dark)
      .then((html) => formula(host.querySelector('.folio-equation-picture')!, html, signal))
      .then(
        () => box?.removeAttribute('aria-invalid'),
        () => signal.aborted || box?.setAttribute('aria-invalid', 'true'),
      )
  }

  private leave(before = false) {
    const { view } = this.options
    // The field reports an edit a moment later.
    this.writeField()
    leaveEquation(view, before)
    view.focus()
  }

  // The toolbar is centered below an equation block, and starts where an equation
  // in the text does.
  private place(tools: HTMLElement) {
    const { host, kind, view } = this.options
    // The field of a cell is much smaller than the page.
    const note = view.state.facet(inCell)?.note ?? view
    const page = note.dom.getBoundingClientRect(),
      all = host.getBoundingClientRect(),
      own = (this.field ?? this.box)!.getBoundingClientRect()
    // It goes to the side with more room when it doesn't fit below.
    const bars = appBars(note)
    const below = page.bottom - bars.bottom - own.bottom,
      above = own.top - page.top - bars.top
    tools.style.maxHeight = Math.max(below, above) - 8 + 'px'
    const width = tools.offsetWidth
    const start = kind === 'math' ? (all.left + all.right - width) / 2 : own.left
    const left = Math.max(page.left + 8, Math.min(start, page.right - width - 8))
    // Without the right side of the equation, CodeMirror would take a toolbar that
    // starts left of the text for one that is out of sight.
    return { top: Math.min(all.top, own.top), bottom: own.bottom, left, right: own.right }
  }

  // Scrolls to the equation with room for the toolbar, clear of the bars that float
  // over the note.
  private readonly keepInView = () =>
    // The note can be in the middle of a change.
    queueMicrotask(() => {
      const { view } = this.options
      const open = view.state.facet(openEquation)
      if (!open || this.closing.signal.aborted) return
      view.dispatch({ effects: EditorView.scrollIntoView(open.to, { yMargin: 60 }) })
    })
}

// What has the caret of the browser while one types in a field.
const sinkOf = (field: MathfieldElement) =>
  field.shadowRoot?.querySelector<HTMLElement>('[part=keyboard-sink]')

// MathLive can't go up or down from the start of a part. This moves the caret past
// the first thing in it, or out of it when it is empty.
function leaveStart(field: MathfieldElement) {
  field.position = field.selection.ranges[0][1]
  const { position } = field
  const start = field.getElementInfo(position)
  if (!start?.depth || start.latex) return
  let next = position + 1
  while ((field.getElementInfo(next)?.depth ?? 0) > start.depth) next++
  if (field.getElementInfo(next)?.latex) field.position = next
}

// Whether what is before the caret has a power or an index. The caret can be before
// or after that.
function hasScript(field: MathfieldElement, script: string) {
  if (!field.selectionIsCollapsed) return false
  const { position } = field
  const next = field.getValue(position, position + 1)
  return (
    field.getValue(position - 1, position).includes(script) || (/^[_^]/.test(next) && next.includes(script))
  )
}

// Adds or removes a row or a column of the matrix at the caret, as one step to
// undo. MathLive only gives one of the new cells a box, and it doesn't remember
// what it removed.
function resizeMatrix(field: MathfieldElement, command: Resize) {
  if (!field.executeCommand(command)) return
  const caret = '\\placeholder[caret]{}'
  const { position, value } = field
  field.insert(caret, { format: 'latex' })
  const marked = field.value
  field.executeCommand('undo')
  // What was there before can be in the history twice.
  const before = field.value
  field.executeCommand('undo')
  if (field.value !== before) field.executeCommand('redo')
  if (command.startsWith('remove')) {
    field.setValue(value, { silenceNotifications: true })
    field.position = position
    return
  }
  const latex = marked.replace(
    /\\begin\{(\w+\*?)\}((?:(?!\\begin|\\end)[^])*)\\end\{\1\}/g,
    (matrix, name: string, body: string) => {
      if (!matrix.includes(caret)) return matrix
      const rows = body.split('\\\\').map((row) =>
        row
          .split('&')
          .map((cell) => cell.trim() || '\\placeholder{}')
          .join(' & '),
      )
      return `\\begin{${name}}${rows.join('\\\\ ')}\\end{${name}}`
    },
  )
  const boxes = latex.split(caret)[0].split('\\placeholder').length
  field.setValue(latex.replace(caret, '\\placeholder{}'), { silenceNotifications: true })
  field.position = 0
  for (let i = 0; i < boxes; i++) field.executeCommand('moveToNextPlaceholder')
}
