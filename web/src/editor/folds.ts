import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import {
  ChangeSet,
  EditorSelection,
  EditorState,
  Facet,
  Prec,
  StateEffect,
  StateField,
  Transaction,
  type ChangeDesc,
  type Extension,
  type TransactionSpec,
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  keymap,
  layer,
  RectangleMarker,
  WidgetType,
  type DecorationSet,
} from '@codemirror/view'
import type { EditorProps } from './types'
import { iconButton, relabel } from './blockTools'
import { formatting } from './presentation'
import { redraw } from './reveal'
import { readSections, type Details, type Section, type Sections } from './sections'

// Collapsed headings and blocks in Live Preview. What is open is a matter of
// this device: it is kept beside the note's other view settings, never in the
// Markdown, so opening a section doesn't edit or sync the note.

export interface Shown {
  section: Section
  open: boolean
}
interface Folds {
  sections: Sections
  // Whether the whole note was parsed.
  done: boolean
  // Where sections start that aren't in their initial state.
  flipped: readonly number[]
  // The sections with a visible heading or title, in order.
  shown: readonly Shown[]
  ranges: DecorationSet
}

const settings = Facet.define<() => EditorProps, () => EditorProps>({ combine: (values) => values[0] })
export const setOpen = StateEffect.define<{ line: number; open: boolean }>({
  map: ({ line, open }, changes) => ({ line: changes.mapPos(line, 1), open }),
})

// The syntax tree of the whole note, where it can be had quickly. The editor
// itself only parses what is near the viewport at first.
export function parsed(state: EditorState) {
  const whole = state.doc.length <= 1_000_000 ? ensureSyntaxTree(state, state.doc.length, 40) : null
  return whole ?? syntaxTree(state)
}

function read(state: EditorState) {
  const tree = parsed(state)
  return { sections: readSections(tree, state.doc), done: tree.length >= state.doc.length }
}

// Until a long note is parsed again, its sections move along with the text.
function mapSections({ list, tags }: Sections, changes: ChangeDesc): Sections {
  const start = (pos: number) => changes.mapPos(pos, 1),
    end = (pos: number) => changes.mapPos(pos, -1)
  return {
    list: list
      .map((s) => ({
        ...s,
        from: start(s.from),
        to: end(s.to),
        line: start(s.line),
        head: end(s.head),
        hide: start(s.hide),
        details: s.details && {
          ...s.details,
          title: start(s.details.title),
          body: start(s.details.body),
          end: end(s.details.end),
          tail: start(s.details.tail),
        },
      }))
      .filter((s) => s.from <= s.head && s.hide < s.to),
    tags: new Set([...tags].map(start)),
  }
}

function arrange(state: EditorState, sections: Sections, done: boolean, flipped: readonly number[]): Folds {
  const shown: Shown[] = [],
    ranges = []
  if (!state.facet(settings)().source) {
    const changed = new Set(flipped)
    let hidden = -1
    for (const section of sections.list) {
      if (section.from <= hidden) continue
      const open = section.open !== changed.has(section.from)
      shown.push({ section, open })
      if (open) continue
      hidden = section.to
      ranges.push(Decoration.replace({ block: true }).range(section.hide, section.to))
    }
  }
  return { sections, done, flipped, shown, ranges: Decoration.set(ranges) }
}

const storageKey = (id: string) => `folio.folds.${id}`
function saved(id: string): Set<string> {
  try {
    const keys = JSON.parse(localStorage.getItem(storageKey(id)) ?? '[]')
    return new Set(Array.isArray(keys) ? keys : [])
  } catch {
    return new Set()
  }
}
function save(id: string, keys: string[]) {
  try {
    if (keys.length) localStorage.setItem(storageKey(id), JSON.stringify(keys))
    else localStorage.removeItem(storageKey(id))
  } catch {
    /* Browser storage may be unavailable. */
  }
}

// Moving the caret with a key or the pointer passes over hidden text. Anything
// else that selects it, such as a search or a link, opens it.
const passes = (tr: Transaction) => tr.isUserEvent('select') && !tr.isUserEvent('select.search')

const folds = StateField.define<Folds>({
  create(state) {
    const { sections, done } = read(state)
    const keys = saved(state.facet(settings)().doc.id)
    const flipped = sections.list.filter((s) => keys.has(s.key)).map((s) => s.from)
    return arrange(state, sections, done, flipped)
  },
  update(value, tr) {
    const { state } = tr
    let { sections, done, flipped } = value
    const redrawn = tr.effects.some((effect) => effect.is(redraw))
    const parsing = !done && syntaxTree(tr.startState) !== syntaxTree(state)
    if (!tr.docChanged && !parsing && !tr.selection && !redrawn && !tr.effects.some((e) => e.is(setOpen)))
      return value
    if (tr.docChanged || parsing) {
      const next = read(state)
      if (next.done || !tr.docChanged) ({ sections, done } = next)
      else {
        sections = mapSections(sections, tr.changes)
        done = false
      }
      if (tr.docChanged)
        flipped = flipped.flatMap((from) => {
          // Its state goes with the heading or title itself.
          const old = value.sections.list.find((s) => s.from === from)
          return old && tr.changes.touchesRange(from, old.head) === 'cover' ? [] : tr.changes.mapPos(from, 1)
        })
      if (done) flipped = flipped.filter((from) => sections.list.some((s) => s.from === from))
      // Notes too long to parse at once get their saved state as they are read.
      if (parsing) {
        const keys = saved(state.facet(settings)().doc.id)
        const known = new Set(value.sections.list.map((s) => s.key))
        for (const s of sections.list)
          if (keys.has(s.key) && !known.has(s.key)) flipped = [...flipped, s.from]
      }
    }
    const isOpen = (s: Section) => s.open !== flipped.includes(s.from)
    const flip = (s: Section) => {
      flipped = flipped.includes(s.from) ? flipped.filter((from) => from !== s.from) : [...flipped, s.from]
    }
    for (const effect of tr.effects)
      if (effect.is(setOpen)) {
        const section = sections.list.find((s) => s.line === effect.value.line)
        if (section && isOpen(section) !== effect.value.open) flip(section)
      }
    // Never leave the caret or an edit where nobody can see it.
    const reveal = (from: number, to: number) => {
      for (const s of sections.list)
        if (!isOpen(s) && s.hide <= to && from <= s.to && !(from <= s.from && to >= s.to)) flip(s)
    }
    if (tr.docChanged || redrawn || (tr.selection && !passes(tr))) {
      const { head } = state.selection.main
      reveal(head, head)
    }
    if (tr.docChanged && !tr.annotation(Transaction.remote))
      tr.changes.iterChangedRanges((_a, _b, from, to) => reveal(from, to))
    if (sections === value.sections && flipped === value.flipped && !redrawn) return value
    return arrange(state, sections, done, flipped)
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.ranges),
    EditorView.atomicRanges.of((view) => view.state.field(field).ranges),
  ],
})

// The sections to remember for this note, or null while nothing new is known.
export function keysToSave(before: EditorState, after: EditorState) {
  const old = before.field(folds),
    value = after.field(folds)
  if (value === old || !value.done) return null
  const keys = ({ sections, flipped }: Folds) =>
    sections.list.filter((s) => flipped.includes(s.from)).map((s) => s.key)
  const next = keys(value)
  // What was opened while the note was still being read hasn't been saved yet.
  return old.done && next.join() === keys(old).join() ? null : next
}

export function shownSections(state: EditorState): readonly Shown[] {
  return state.field(folds, false)?.shown ?? []
}
// The collapsed text, from the first hidden line to the last one.
export function collapsed(state: EditorState) {
  return shownSections(state).flatMap(({ section, open }) =>
    open ? [] : [{ from: section.hide, to: section.to }],
  )
}
// Where the HTML that only marks collapsible blocks starts.
export function sectionTags(state: EditorState): ReadonlySet<number> {
  return state.field(folds, false)?.sections.tags ?? new Set()
}

type Block = Shown & { section: Section & { details: Details } }
const isBlock = (shown: Shown): shown is Block => !!shown.section.details

// The collapsible block whose title holds this range.
export function titleAt(state: EditorState, from: number, to = from) {
  if (!state.facet(formatting)) return
  return shownSections(state)
    .filter(isBlock)
    .find(({ section: s }) => from >= s.line && to <= s.hide - 1)
}

// Positions in hidden text, and the visible ones around them.
interface Gap {
  before: number | null
  after: number | null
  block: boolean
}
function gapAt(state: EditorState, pos: number): Gap | undefined {
  const formatted = !!state.facet(formatting)
  const next = (to: number) => (to < state.doc.length ? to + 1 : null)
  for (const { section: s, open } of shownSections(state)) {
    if (pos < s.from) return
    const block = !!s.details
    if (!open && pos > s.head && pos <= s.to && (formatted || pos >= s.hide))
      return { before: s.head, after: next(s.to), block }
    if (!formatted || !s.details) continue
    const { title, body, end } = s.details
    if (pos < s.line) return { before: s.from ? s.from - 1 : null, after: title, block }
    if (!open) continue
    if (pos > s.head && pos < body) return { before: s.head, after: body, block }
    if (pos > end && pos <= s.to) return { before: end, after: next(s.to), block }
  }
}

// Take a caret out of hidden text. It crosses only when it moves on from the
// very edge, so End stays on its line. A click has no direction.
export function leaveGap(state: EditorState, pos: number, forward: boolean | null, old: number) {
  let gap = gapAt(state, pos)
  if (!gap) return pos
  const edge = gap.before
  const through = !!forward && old === edge
  for (let i = 0; gap && i < 64; i++) {
    const next: number | null = through ? gap.after : (gap.before ?? gap.after)
    if (next === null) return edge ?? pos
    pos = next
    gap = gapAt(state, pos)
  }
  return pos
}

type Filtered = Transaction | TransactionSpec | readonly TransactionSpec[]

function select(tr: Transaction): Filtered {
  const state = tr.startState,
    { main } = tr.newSelection
  const pointer = tr.isUserEvent('select.pointer')
  const old = state.selection.main.head
  let { anchor, head } = main
  // Selecting everything includes what is hidden at the end.
  const everything = !main.empty && !pointer && head === state.doc.length
  if (!everything) head = leaveGap(state, head, pointer ? null : head >= old, old)
  if (main.empty) anchor = head
  else if (anchor !== state.selection.main.anchor) anchor = leaveGap(state, anchor, null, anchor)
  // A triple click on a title takes the text, not the tags around it.
  const from = Math.min(anchor, head),
    to = Math.max(anchor, head)
  const block = from < to ? titleAt(state, from) : undefined
  if (block) {
    const { section: s, open } = block
    if (to <= (open ? s.details.body : s.to + 1)) {
      const start = Math.max(from, s.details.title)
      const end = pointer ? Math.min(to, s.head) : to
      ;[anchor, head] = anchor < head ? [start, end] : [end, start]
    }
  }
  if (anchor === main.anchor && head === main.head) return tr
  return {
    selection: main.empty
      ? EditorSelection.cursor(head, 0, undefined, main.goalColumn)
      : EditorSelection.single(anchor, head),
    userEvent: tr.annotation(Transaction.userEvent),
    effects: tr.effects,
    scrollIntoView: tr.scrollIntoView,
  }
}

// What is left of a block's tags when the block itself goes away.
function tagRanges(state: EditorState, { section: s }: Block, keepLine = true) {
  const { doc } = state
  const { title, body, tail } = s.details
  const closing = doc.lineAt(s.to)
  // Keep a blank line between the text and whatever follows it.
  const follows = s.to < doc.length && /\S/.test(doc.lineAt(s.to + 1).text)
  const empty = keepLine && title === s.head
  return [
    { from: s.from, to: empty ? body : title },
    { from: empty ? body : s.head, to: empty ? body : s.hide - 1 },
    { from: !follows ? tail - 1 : closing.from - (tail < closing.from ? 1 : 0), to: s.to },
  ]
}

function unwrap(state: EditorState, block: Block): TransactionSpec {
  const { section: s } = block
  const { doc } = state
  const bare = s.head === s.details.title && !doc.sliceString(s.details.body, s.details.end).trim()
  return {
    changes: bare ? { from: s.from, to: s.to } : tagRanges(state, block).filter((r) => r.from < r.to),
    selection: { anchor: s.from },
    // Not a plain Backspace: that would only take the hidden tag before it.
    userEvent: 'delete.block',
    scrollIntoView: true,
  }
}

// Enter in a title goes on in the text, and takes along what follows the caret.
// At the start of the title it adds a line above the block.
function enterTitle(state: EditorState, { section: s }: Block, from: number, to: number): TransactionSpec {
  const { doc } = state
  const { title, body } = s.details
  if (to === title && title < s.head)
    return {
      changes: { from: s.from, insert: state.lineBreak },
      selection: { anchor: title + 1 },
      // Plain input would go past the hidden tag.
      userEvent: 'input.line',
      scrollIntoView: true,
    }
  const rest = doc.sliceString(to, s.head)
  const taken = /\S/.test(doc.lineAt(body).text)
  const insert = rest + (taken ? state.lineBreak : '')
  return {
    changes: [
      { from, to: s.head },
      { from: body, insert },
    ],
    selection: { anchor: body - (s.head - from) },
    effects: setOpen.of({ line: s.line, open: true }),
    userEvent: 'input',
    scrollIntoView: true,
  }
}

function edit(tr: Transaction): Filtered {
  const state = tr.startState,
    { doc } = state,
    { main } = state.selection
  const event = tr.annotation(Transaction.userEvent) ?? ''
  if (!/^(?:input|delete)(?:\.|$)/.test(event) && !event.startsWith('move')) return tr
  if (event.startsWith('input.ai')) return tr
  const formatted = !!state.facet(formatting)
  const blocks = formatted ? shownSections(state).filter(isBlock) : []
  // Moving or copying a title line would take the tags apart.
  if (event === 'move.line' || event === 'input.copyline')
    return blocks.some(({ section: s }) => main.from <= s.hide - 1 && main.to >= s.from) ? [] : tr
  if (event.startsWith('move')) return tr
  let count = 0,
    from = 0,
    to = 0,
    text = ''
  tr.changes.iterChanges((a, b, _c, _d, insert) => {
    count++
    from = a
    to = b
    text = insert.toString()
  })
  const go = (anchor: number): Filtered =>
    anchor === main.head ? [] : { selection: { anchor }, userEvent: 'select', scrollIntoView: true }

  if (count === 1 && main.empty && !text && /^delete\.(?:back|for)ward$/.test(event)) {
    const backward = event === 'delete.backward',
      { head } = main
    const title = titleAt(state, head)
    if (title) {
      const { section: s } = title
      from = Math.max(from, s.details.title)
      to = Math.min(to, s.head)
      if (from < to) return { changes: { from, to }, userEvent: event, scrollIntoView: true }
      return backward && head <= s.details.title ? unwrap(state, title) : []
    }
    const line = doc.lineAt(head)
    const gap = (backward ? head > line.from : head < line.to)
      ? undefined
      : gapAt(state, head + (backward ? -1 : 1))
    if (backward && gap) {
      // The empty line below goes too, unless it keeps two blocks apart.
      const spare = !line.length && line.number < doc.lines && !/\S/.test(doc.line(line.number + 1).text)
      const before = leaveGap(state, head - 1, false, head)
      return spare
        ? {
            changes: { from: head, to: head + 1 },
            selection: { anchor: before },
            userEvent: event,
            scrollIntoView: true,
          }
        : go(before)
    }
    if (!backward && head === line.to) {
      const below = blocks.find(({ section: s }) => s.from === head + 1)
      if (below && line.length) return go(below.section.details.title)
      if (!below && gap) return []
    }
    return tr
  }

  // Before the hidden tag, the caret is at the start of the title as well.
  if (
    count === 1 &&
    main.empty &&
    from === to &&
    from === main.head &&
    /^input(?:\.type|\.paste)?$/.test(event)
  ) {
    const own = blocks.find(({ section: s }) => from >= s.line && from < s.details.title)
    if (own) from = to = own.section.details.title
  }
  const title =
    count === 1 ? blocks.find(({ section: s }) => from >= s.details.title && to <= s.head) : undefined
  if (title) {
    if (/^\n[ \t]*$/.test(text)) return enterTitle(state, title, from, to)
    // The title is one line of HTML.
    const clean = text.replace(/\s*\n\s*/g, ' ').replace(/</g, '&lt;')
    if (clean === text && !(main.empty && main.head < from)) return tr
    return {
      changes: { from, to, insert: clean },
      selection: { anchor: from + clean.length },
      userEvent: event,
      scrollIntoView: tr.scrollIntoView,
    }
  }

  if (count === 1 && from < to) {
    const replace = (from: number, to: number): Filtered => ({
      changes: { from, to, insert: text },
      selection: { anchor: from + text.length },
      userEvent: event,
      scrollIntoView: tr.scrollIntoView,
    })
    // A selection of nothing but the break after a title or a block holds text
    // that isn't on screen. It stays.
    const gap = gapAt(state, from + 1)
    if (gap?.before === from && gap.after === to) return text ? replace(from, from) : []
    // A selection up to a title stops above that block.
    const below = blocks.find(({ section: s }) => from < s.from && to >= s.from && to <= s.details.title)
    if (below) {
      const start = below.section.from
      return replace(from, !text && from === doc.lineAt(from).from ? start : start - 1)
    }
  }

  // An edit that takes away one of the tags takes the others too.
  const rest: { from: number; to: number }[] = []
  for (const block of blocks) {
    const { section: s } = block
    const parts = tagRanges(state, block, false)
    let whole = false,
      touched = false
    tr.changes.iterChangedRanges((a, b) => {
      if (a <= s.from && b >= s.to) whole = true
      else if (a < b) touched ||= parts.some((part) => a < part.to && b > part.from)
    })
    if (whole || !touched) continue
    for (const part of parts) {
      const range = { from: tr.changes.mapPos(part.from, 1), to: tr.changes.mapPos(part.to, -1) }
      if (range.from < range.to) rest.push(range)
    }
  }
  if (!rest.length) return tr
  const changes = ChangeSet.of(rest, tr.newDoc.length)
  return [tr, { changes, selection: tr.newSelection.map(changes), sequential: true }]
}

const guard = EditorState.transactionFilter.of((tr): Filtered => {
  const state = tr.startState
  if (!shownSections(state).length || tr.annotation(Transaction.remote)) return tr
  if (state.selection.ranges.length !== 1 || tr.newSelection.ranges.length !== 1) return tr
  if (tr.docChanged) return edit(tr)
  return tr.selection && passes(tr) ? select(tr) : tr
})

export class SectionToggle extends WidgetType {
  constructor(
    readonly open: boolean,
    readonly inTitle: boolean,
  ) {
    super()
  }
  eq(other: SectionToggle) {
    return this.open === other.open && this.inTitle === other.inTitle
  }
  private show(button: HTMLElement) {
    button.className = 'folio-fold' + (this.inTitle ? ' folio-fold-title' : '')
    relabel(button, this.open ? 'Collapse' : 'Expand')
    button.setAttribute('aria-expanded', String(this.open))
  }
  toDOM(view: EditorView) {
    const button = iconButton('', 'chevronRight', () => {
      const line = view.state.doc.lineAt(view.posAtDOM(button)).from
      const shown = shownSections(view.state).find(({ section }) => section.line === line)
      if (shown) toggle(view, shown)
    })
    button.contentEditable = 'false'
    this.show(button)
    return button
  }
  updateDOM(button: HTMLElement) {
    this.show(button)
    return true
  }
}

// Room below the text of an open block, in place of its closing tag.
export class SectionEnd extends WidgetType {
  eq() {
    return true
  }
  get estimatedHeight() {
    return 8
  }
  toDOM() {
    const end = document.createElement('div')
    end.className = 'folio-details-end'
    return end
  }
  ignoreEvent() {
    return false
  }
}

function toggle(view: EditorView, { section: s, open }: Shown) {
  const { main } = view.state.selection
  const inside = (pos: number) => pos > s.head && pos <= s.to
  view.dispatch({
    effects: setOpen.of({ line: s.line, open: !open }),
    selection: open && (inside(main.head) || inside(main.anchor)) ? { anchor: s.head } : undefined,
  })
}

// The innermost section around the caret.
function toggleAt(open: boolean) {
  return (view: EditorView) => {
    const { head } = view.state.selection.main
    const around = shownSections(view.state).filter(
      ({ section: s, open: is }) => is !== open && s.from <= head && head <= s.to,
    )
    if (!around.length) return false
    toggle(view, around[around.length - 1])
    return true
  }
}

// A block that ends the note leaves no line to write on below it, so add one.
function writeBelow(view: EditorView) {
  const { state } = view,
    { length } = state.doc
  const gap = gapAt(state, length)
  if (!gap?.block || gap.after !== null || state.readOnly || !state.facet(formatting)) return false
  view.dispatch({
    changes: { from: length, insert: state.lineBreak },
    selection: { anchor: length + 1 },
    userEvent: 'input',
    scrollIntoView: true,
  })
  return true
}

// The room between the frame of a block and the text in it. Lines and blocks
// inside are moved in by it, once for every frame around them.
export const FRAME_ROOM = 16

// The frame around each block, drawn behind the text. It starts where the text
// around the block does, like code and tables.
const frames = layer({
  above: false,
  class: 'folio-details-layer',
  update: (update) =>
    update.docChanged ||
    update.viewportChanged ||
    update.geometryChanged ||
    update.startState.field(folds) !== update.state.field(folds),
  markers(view) {
    const { from, to } = view.viewport
    const scroller = view.scrollDOM.getBoundingClientRect(),
      content = view.contentDOM.getBoundingClientRect()
    const x = content.left - scroller.left + view.scrollDOM.scrollLeft
    const y = view.documentTop - scroller.top + view.scrollDOM.scrollTop
    return shownSections(view.state)
      .filter(isBlock)
      .filter(({ section: s }) => s.from <= to && s.to >= from)
      .map(({ section: s }) => {
        const inset = s.details.depth * FRAME_ROOM
        const top = view.lineBlockAt(s.line).top,
          { bottom } = view.lineBlockAt(s.to)
        return new RectangleMarker(
          'folio-details',
          x + inset,
          y + top,
          content.width - 2 * inset,
          bottom - top,
        )
      })
  },
})

export function folding(props: () => EditorProps): Extension {
  return [
    settings.of(props),
    folds,
    guard,
    frames,
    EditorView.updateListener.of(({ state, startState }) => {
      const keys = keysToSave(startState, state)
      if (keys) save(props().doc.id, keys)
    }),
    // Before the editor's own arrow keys, which stop at the end of the note.
    Prec.high(
      keymap.of([
        {
          key: 'ArrowDown',
          run(view) {
            const { main } = view.state.selection
            if (!main.empty || !gapAt(view.state, view.state.doc.length)?.block) return false
            const { head } = view.moveVertically(main, true)
            return (head === main.head || head === view.state.doc.length) && writeBelow(view)
          },
        },
        { key: 'Ctrl-Shift-[', mac: 'Cmd-Alt-[', run: toggleAt(false) },
        { key: 'Ctrl-Shift-]', mac: 'Cmd-Alt-]', run: toggleAt(true) },
      ]),
    ),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0 || event.shiftKey || event.target !== view.contentDOM) return false
        if (event.clientY < view.documentTop + view.lineBlockAt(view.state.doc.length).bottom) return false
        if (!writeBelow(view)) return false
        event.preventDefault()
        view.focus()
        return true
      },
    }),
  ]
}
