import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import {
  EditorState,
  StateEffect,
  StateField,
  type ChangeSpec,
  type TransactionSpec,
} from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import type { Tree } from '@lezer/common'
import { bodyStart } from '../../markdown/properties'
import { keepsBlanks } from '../../vault/noteFolders'
import { fillTemplate, headerChanges, type Values } from '../../vault/templates'
import { insertionPoint, isBare } from '../text/newBlock'
import { treeTo } from '../text/syntax'
import type { Span } from '../text/textChanges'
import type { EditorProps } from '../types'
import { markdownSupport } from '../../markdown/grammar'

// CodeMirror's own snippets forget their fields when the caret leaves them and
// change the indentation. Blanks are part of the note instead, so they can
// still be filled in after a reload or on another device.
export class BlankWidget extends WidgetType {
  constructor(
    readonly words: string,
    readonly selected: boolean,
  ) {
    super()
  }
  override eq(other: BlankWidget) {
    return other.words === this.words && other.selected === this.selected
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'folio-field'
    span.dataset.blank = this.words
    span.textContent = this.words
    this.updateDOM(span)
    return span
  }
  override updateDOM(span: HTMLElement) {
    if (span.dataset.blank !== this.words) return false
    span.classList.toggle('is-selected', this.selected)
    return true
  }
  override ignoreEvent() {
    return false
  }
}

function blanksIn(tree: Tree, tables: boolean) {
  const found: Span[] = []
  tree.iterate({
    enter({ name, from, to }) {
      if (name === 'Blank') found.push({ from, to })
      // Live Preview edits a table cell by cell.
      return tables || name !== 'Table'
    },
  })
  return found
}

function blanks(state: EditorState, source: boolean) {
  return blanksIn(treeTo(state, state.doc.length), source)
}

const fill = StateEffect.define<Span | null>()
// The blank being filled in, for as long as the caret stays in it.
export const filling = StateField.define<Span | null>({
  create: () => null,
  update(span, tr) {
    for (const effect of tr.effects) if (effect.is(fill)) return effect.value
    if (!span || (!tr.docChanged && !tr.selection)) return span
    const from = tr.changes.mapPos(span.from, -1),
      to = tr.changes.mapPos(span.to, 1)
    const { main } = tr.newSelection
    if (main.from < from || main.to > to || tr.newDoc.lineAt(from).to < to) return null
    return { from, to }
  },
})

const select = (span: Span): TransactionSpec => ({
  selection: { anchor: span.from, head: span.to },
  effects: fill.of(span),
  scrollIntoView: true,
})

// Selects the first blank of a page. False when it has none.
export function focusBlank(view: EditorView, source: boolean) {
  const [first] = blanks(view.state, source)
  if (!first) return false
  view.dispatch(select(first))
  view.focus()
  return true
}

export function blankKeys(source: () => boolean) {
  const go = (step: 1 | -1) => (view: EditorView) => {
    const at = view.state.field(filling)
    if (!at) return false
    const all = blanks(view.state, source())
    const next =
      step > 0
        ? (all.find((one) => one.from >= at.to) ?? all.find((one) => one.to <= at.from))
        : all.findLast((one) => one.to <= at.from)
    if (next) view.dispatch(select(next))
    // Nothing is left to fill in, so writing goes on after the last one.
    else if (step > 0) view.dispatch({ selection: { anchor: at.to }, effects: fill.of(null) })
    return true
  }
  return { key: 'Tab', run: go(1), shift: go(-1) }
}

/**
 * Goes on with the next blank after one was filled in. False when that one was left
 * as it is or none is left, so that Enter can send the text.
 */
export function confirmBlank(view: EditorView) {
  const at = view.state.field(filling, false)
  const all = at ? blanks(view.state, true) : []
  if (!all.length || all.some((one) => one.from === at!.from)) return false
  return blankKeys(() => true).run(view)
}

export const blankClicks = EditorView.domEventHandlers({
  mousedown(event, view) {
    const element = (event.target as Element).closest('[data-blank]')
    if (!element || event.button || event.shiftKey || view.state.readOnly) return false
    const from = view.posAtDOM(element)
    const node = syntaxTree(view.state).resolveInner(from, 1)
    if (node.name !== 'Blank') return false
    event.preventDefault()
    view.dispatch(select(node))
    view.focus()
    return true
  },
})

// A new page gets its title after its text.
export function fillTitle(view: EditorView, title: string, { doc }: EditorProps) {
  if (!title || keepsBlanks(doc.path)) return
  const { state } = view
  const changes = blanks(state, true)
    .filter(({ from, to }) => /^\{\{[ \t]*title[ \t]*\}\}$/i.test(state.sliceDoc(from, to)))
    .map((span) => ({ ...span, insert: title }))
  if (changes.length) view.dispatch({ changes, userEvent: 'input.insert' })
}

export function emptyPage(text: string) {
  const last = text.trimEnd()
  return !last || (/(?:^|\n)(?:---|\.\.\.)$/.test(last) && !text.slice(bodyStart(text)).trim())
}

// Keeps a place below the first line of an empty page.
export function emptyPageSlot(host: HTMLElement) {
  const widget = new (class extends WidgetType {
    private resize?: ResizeObserver
    toDOM(view: EditorView) {
      this.resize = new ResizeObserver(() => view.requestMeasure())
      this.resize.observe(host)
      return host
    }
    override destroy() {
      this.resize?.disconnect()
    }
  })()
  const place = (state: EditorState) =>
    state.doc.length < 8192 && emptyPage(state.doc.toString())
      ? Decoration.set(Decoration.widget({ widget, block: true, side: 1 }).range(state.doc.length))
      : Decoration.none
  return StateField.define({
    create: place,
    update: (value, tr) => (tr.docChanged ? place(tr.state) : value),
    provide: (field) => EditorView.decorations.from(field),
  })
}

// One line of text goes where the caret is. Blocks get lines of their own.
const startsBlock = /^(?:(?:#{1,6}|[-+*]|\d+[.)]|>)[ \t]|---|\$\$|```|~~~|\||<|!\[)/

// Fills an empty page with a template, or adds it to a note in place of `typed`,
// such as the command that chose it. The first blank is selected.
export function templateEdit(
  state: EditorState,
  source: string,
  values: Values,
  typed: Span,
): TransactionSpec {
  const { doc } = state
  const text = doc.toString()
  const { header, body } = fillTemplate(source.replace(/\r\n?/g, '\n'), values)
  const rest = text.slice(0, typed.from) + text.slice(typed.to)
  const changes: ChangeSpec[] = []
  // Where the text goes, what goes before it, and how far that moves it.
  let at: number,
    before: string,
    written: string,
    moved = 0
  const merge = (note: string) => {
    for (const change of headerChanges(note, header)) {
      changes.push(change)
      moved += change.insert.length - (change.to - change.from)
    }
  }
  if (emptyPage(rest)) {
    const start = bodyStart(rest)
    if (start) merge(rest)
    at = start
    before = start ? '\n' : header
    written = start ? body.replace(/^\n/, '') : body
    changes.push({ from: start, to: text.length, insert: before + written })
  } else {
    merge(text)
    written = body.replace(/^(?:[ \t]*\n)+/, '').trimEnd()
    const line = doc.lineAt(typed.from)
    const left = state.sliceDoc(line.from, typed.from) + state.sliceDoc(typed.to, line.to)
    if (!written.includes('\n') && (!startsBlock.test(written) || !left)) {
      at = typed.from
      // A button can add it right after a word.
      before = /\S$/.test(state.sliceDoc(line.from, at)) ? ' ' : ''
      changes.push({ ...typed, insert: before + written })
    } else {
      const filled = (n: number) => n > 0 && n <= doc.lines && /\S/.test(doc.line(n).text)
      const end = insertionPoint(state, typed.from)
      const after = filled(doc.lineAt(end).number + 1) ? '\n' : ''
      if (end > line.to) {
        // The rest of a callout stays together above it.
        const gone = isBare(left) ? { from: line.from - 1, to: line.to } : typed
        at = end - (gone.to - gone.from)
        before = '\n\n'
        changes.push(gone, { from: end, insert: before + written + after })
      } else if (isBare(left)) {
        at = line.from
        before = filled(line.number - 1) ? '\n' : ''
        changes.push({ from: line.from, to: line.to, insert: before + written + after })
      } else {
        at = line.to - (typed.to - typed.from)
        before = '\n\n'
        if (typed.to === line.to) changes.push({ ...typed, insert: before + written + after })
        else changes.push(typed, { from: line.to, insert: before + written + after })
      }
    }
  }
  const start = at + moved + before.length
  const [first] = blanksIn(markdownSupport.language.parser.parse(written), false)
  const span = first && { from: start + first.from, to: start + first.to }
  return {
    changes,
    selection: span ? { anchor: span.from, head: span.to } : { anchor: start + written.trimEnd().length },
    effects: fill.of(span ?? null),
    annotations: isolateHistory.of('full'),
    userEvent: 'input.insert',
    scrollIntoView: true,
  }
}
