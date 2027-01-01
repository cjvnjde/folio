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
  ViewPlugin,
  WidgetType,
  type DecorationSet,
} from '@codemirror/view'
import { keepFolds, readFolds, watchFolds } from '../../sync/folds'
import type { EditorProps } from '../types'
import { iconButton, relabel } from '../parts/blockTools'
import { commandKeys } from '../parts/commandKeys'
import { barSpace } from '../parts/pageSize'
import { formatting } from '../text/presentation'
import { redraw } from '../text/reveal'
import { singleChange, type Filtered } from '../text/transactions'
import { readSections, type Details, type Section, type Sections } from './sections'

// Collapsed headings and blocks in Live Preview, and long code that shows only its
// first lines. What is open is kept beside the note and never in the Markdown, so opening
// a section doesn't edit the note. It is the same on all devices: sync/folds.ts.

export interface Shown {
  section: Section
  open: boolean
}
interface Asleep {
  from: number
  key: string
}
interface Folds {
  sections: Sections
  // Whether the whole note was parsed.
  done: boolean
  // Where sections start that aren't in the state that their Markdown says. Long code is
  // open by that, so that it stays as it is while it is written, and is here while it is short.
  flipped: readonly number[]
  // Those of them that are no sections at the moment, because of a fence that is being written
  // above them, for example. They will be the same again after that.
  asleep: readonly Asleep[]
  // The sections with a visible heading or title, in order.
  shown: readonly Shown[]
  // What is hidden, and the parts of it that the caret passes over.
  ranges: DecorationSet
  passed: DecorationSet
  // The page is being printed, with all of its code.
  printing: boolean
}

const settings = Facet.define<() => EditorProps, () => EditorProps>({ combine: (values) => values[0] })
export const setOpen = StateEffect.define<{ line: number; open: boolean }>({
  map: ({ line, open }, changes) => ({ line: changes.mapPos(line, 1), open }),
})

const setPrinting = StateEffect.define<boolean>()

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

function arrange(
  state: EditorState,
  { sections, printing, ...rest }: Omit<Folds, 'shown' | 'ranges' | 'passed'>,
): Folds {
  const shown: Shown[] = [],
    ranges = [],
    passed = []
  if (!state.facet(settings)().source) {
    const changed = new Set(rest.flipped)
    let hidden = -1
    for (const section of sections.list) {
      if (section.from <= hidden) continue
      const open = section.open !== changed.has(section.from) || (printing && !!section.code)
      shown.push({ section, open })
      if (open) continue
      hidden = section.to
      const range = Decoration.replace({ block: true }).range(section.hide, section.to)
      ranges.push(range)
      if (!section.code) passed.push(range)
    }
  }
  return {
    ...rest,
    sections,
    shown,
    ranges: Decoration.set(ranges),
    passed: Decoration.set(passed),
    printing,
  }
}

const saved = (state: EditorState) => readFolds(state.facet(settings)().doc.id)
// Remembers long code that was opened, and any other section that isn't as its Markdown says.
// The same rule tells from what is remembered whether the section is flipped.
const isKept = (section: Section, flipped: boolean) => flipped !== !!section.code

// Moving the caret with a key or the pointer passes over hidden text. Anything
// else that selects it, such as a search or a link, opens it. Long code also opens
// for the caret, because its hidden lines are the next ones of the same text.
export const passes = (tr: Transaction) => tr.isUserEvent('select') && !tr.isUserEvent('select.search')

// Whether something is written like the start of a section.
const start = /^ {0,3}(?:#{1,6}[ \t]|<(?:details|summary))|`{3}|~{3}/i
const underline = /^ {0,3}(?:=+|-+)[ \t]*$/
function startsHere({ doc }: EditorState, from: number) {
  const { text, number } = doc.lineAt(from)
  return start.test(text) || (number < doc.lines && underline.test(doc.line(number + 1).text))
}

const folds = StateField.define<Folds>({
  create(state) {
    const { sections, done } = read(state)
    const keys = saved(state)
    const flipped = sections.list.filter((s) => isKept(s, keys.has(s.key))).map((s) => s.from)
    return arrange(state, { sections, done, flipped, asleep: [], printing: false })
  },
  update(value, tr) {
    const { state } = tr
    let { sections, done, flipped, asleep, printing } = value
    const redrawn = tr.effects.some((effect) => effect.is(redraw))
    for (const effect of tr.effects) if (effect.is(setPrinting)) printing = effect.value
    const parsing = !done && syntaxTree(tr.startState) !== syntaxTree(state)
    const asked = tr.effects.some((effect) => effect.is(setOpen)) || printing !== value.printing
    if (!tr.docChanged && !parsing && !tr.selection && !redrawn && !asked) return value
    if (tr.docChanged || parsing) {
      const next = read(state)
      if (next.done || !tr.docChanged) ({ sections, done } = next)
      else {
        sections = mapSections(sections, tr.changes)
        done = false
      }
      const names = new Map<number, string>()
      for (const { from, key } of [...value.sections.list.filter((s) => !s.code), ...asleep])
        names.set(from, key)
      let places = flipped.map((from) => ({ from, key: names.get(from) }))
      if (tr.docChanged)
        places = places.flatMap(({ from, key }) => {
          // Its state goes with the heading or title itself.
          const old = value.sections.list.find((s) => s.from === from)
          return old && tr.changes.touchesRange(from, old.head) === 'cover'
            ? []
            : { from: tr.changes.mapPos(from, 1), key }
        })
      const starts = new Set(sections.list.map((s) => s.from))
      if (done) places = places.filter(({ from }) => starts.has(from) || startsHere(state, from))
      flipped = places.map(({ from }) => from)
      asleep = places.flatMap(({ from, key }) => (key && !starts.has(from) ? { from, key } : []))
      // Notes too long to parse at once get their saved state as they are read. The state of a
      // section from another device can be here before its text.
      const remote = !!tr.annotation(Transaction.remote)
      if (parsing || remote) {
        const keys = saved(state)
        const known = new Set(value.sections.list.map((s) => s.key))
        for (const s of sections.list)
          if (
            isKept(s, keys.has(s.key)) &&
            !known.has(s.key) &&
            !flipped.includes(s.from) &&
            (parsing || !s.code)
          )
            flipped = [...flipped, s.from]
      }
    }
    const isOpen = (s: Section) => s.open !== flipped.includes(s.from)
    const flip = (s: Section) => {
      flipped = flipped.includes(s.from) ? flipped.filter((from) => from !== s.from) : [...flipped, s.from]
    }
    // Code that comes in as a whole starts short, as after pasting it.
    if (tr.docChanged)
      tr.changes.iterChangedRanges((_a, _b, from, to) => {
        for (const s of sections.list) if (s.code && isOpen(s) && from <= s.from && to >= s.to) flip(s)
      })
    for (const effect of tr.effects)
      if (effect.is(setOpen)) {
        const section = sections.list.find((s) => s.line === effect.value.line)
        if (section && isOpen(section) !== effect.value.open) flip(section)
      }
    // Adding or removing blank lines right before a new or deleted heading below a collapsed
    // heading doesn't change the collapsed heading's own text.
    const onlyBoundaryBreaks = (s: Section, oldFrom: number, oldTo: number, from: number, to: number) => {
      if (s.details || s.code || from < s.hide) return false
      const old = value.sections.list.find(
        (o) => !o.details && !o.code && tr.changes.mapPos(o.from, 1) === s.from,
      )
      if (!(to > s.to || (old && oldTo > old.to))) return false
      const added = state.sliceDoc(from, Math.min(to, s.to + 1))
      const oldEnd = old ? Math.min(old.to + 1, tr.startState.doc.length) : 0
      const removed =
        old && oldFrom < oldEnd ? tr.startState.sliceDoc(Math.max(oldFrom, old.hide), oldEnd) : ''
      return /^\n*$/.test(added) && /^\n*$/.test(removed)
    }
    // Never leave the caret or an edit where nobody can see it.
    const reveal = (from: number, to: number, list = sections.list, old?: { from: number; to: number }) => {
      for (const s of list)
        if (
          !isOpen(s) &&
          s.hide <= to &&
          from <= s.to &&
          !(from <= s.from && to >= s.to) &&
          !(old && onlyBoundaryBreaks(s, old.from, old.to, from, to))
        )
          flip(s)
    }
    const all = tr.docChanged || redrawn || (tr.selection && !passes(tr))
    const { anchor, head } = state.selection.main
    for (const pos of [anchor, head])
      reveal(pos, pos, all ? sections.list : sections.list.filter((s) => s.code))
    if (tr.docChanged && !tr.annotation(Transaction.remote))
      tr.changes.iterChangedRanges((oldFrom, oldTo, from, to) =>
        reveal(from, to, sections.list, { from: oldFrom, to: oldTo }),
      )
    if (sections === value.sections && flipped === value.flipped && !redrawn && printing === value.printing)
      return value
    return arrange(state, { sections, done, flipped, asleep, printing })
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.ranges),
    EditorView.atomicRanges.of((view) => view.state.field(field).passed),
  ],
})

/**
 * What to remember after a change: the sections that show other than their Markdown says now,
 * and those that did before. `known` is what was remembered so far.
 */
export function foldChanges(before: EditorState, after: EditorState, known: () => ReadonlySet<string>) {
  const old = before.field(folds),
    value = after.field(folds)
  if (value === old || !value.done) return []
  const keysOf = ({ sections, flipped, asleep }: Folds) =>
    new Set(
      [...sections.list.filter((s) => isKept(s, flipped.includes(s.from))), ...asleep].map((s) => s.key),
    )
  const now = keysOf(value)
  // What was opened while the note was still being read isn't remembered yet. Then nobody
  // can tell what became of the sections that this text doesn't have.
  const here = new Set(value.sections.list.map((s) => s.key))
  const was = old.done ? keysOf(old) : new Set([...known()].filter((key) => here.has(key)))
  return [
    ...[...now].filter((key) => !was.has(key)).map((section) => ({ section, turned: true })),
    ...[...was].filter((key) => !now.has(key)).map((section) => ({ section, turned: false })),
  ]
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
/** The long block of code that starts on this line, whether it is open or not. */
export const longCodeAt = (state: EditorState, line: number) =>
  shownSections(state).find(({ section }) => section.code && section.line === line)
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
function gapAt(state: EditorState, pos: number, click = false): Gap | undefined {
  const formatted = !!state.facet(formatting)
  const next = (to: number) => (to < state.doc.length ? to + 1 : null)
  for (const { section: s, open } of shownSections(state)) {
    if (pos < s.from) return
    // The caret opens long code. A click doesn't, as the text would move away below the mouse.
    if (s.code && !click) continue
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
  const click = forward === null
  let gap = gapAt(state, pos, click)
  if (!gap) return pos
  const edge = gap.before
  const through = !!forward && old === edge
  for (let i = 0; gap && i < 64; i++) {
    const next: number | null = through ? gap.after : (gap.before ?? gap.after)
    if (next === null) return edge ?? pos
    pos = next
    gap = gapAt(state, pos, click)
  }
  return pos
}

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
  if (event.startsWith('input.ai')) {
    // Keep a caret sitting at the start of a section on that section when an edit inserts
    // lines right above it, instead of leaving it in a hidden blank line of the section above.
    if (
      main.empty &&
      !tr.selection &&
      shownSections(state).some(({ section }) => section.from === main.head)
    ) {
      const moved = tr.changes.mapPos(main.head, 1)
      if (moved !== tr.newSelection.main.head) return [tr, { selection: { anchor: moved }, sequential: true }]
    }
    return tr
  }
  const formatted = !!state.facet(formatting)
  const blocks = formatted ? shownSections(state).filter(isBlock) : []
  // Moving or copying a title line would take the tags apart.
  if (event === 'move.line' || event === 'input.copyline')
    return blocks.some(({ section: s }) => main.from <= s.hide - 1 && main.to >= s.from) ? [] : tr
  if (event.startsWith('move')) return tr
  const change = singleChange(tr)
  let { from, to } = change ?? { from: 0, to: 0 }
  const text = change?.insert ?? ''
  const go = (anchor: number): Filtered =>
    anchor === main.head ? [] : { selection: { anchor }, userEvent: 'select', scrollIntoView: true }

  if (change && main.empty && !text && /^delete\.(?:back|for)ward$/.test(event)) {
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
  if (change && main.empty && from === to && from === main.head && /^input(?:\.type|\.paste)?$/.test(event)) {
    const own = blocks.find(({ section: s }) => from >= s.line && from < s.details.title)
    if (own) from = to = own.section.details.title
  }
  const title = change ? blocks.find(({ section: s }) => from >= s.details.title && to <= s.head) : undefined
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

  if (change && from < to) {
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
  override eq(other: SectionToggle) {
    return this.open === other.open && this.inTitle === other.inTitle
  }
  private show(button: HTMLElement) {
    button.className = 'folio-fold' + (this.inTitle ? ' folio-fold-title' : '')
    relabel(button, this.open ? 'Collapse' : 'Expand')
    button.setAttribute('aria-expanded', String(this.open))
  }
  toDOM(view: EditorView) {
    let lastTouch = 0
    const flip = () => {
      const line = view.state.doc.lineAt(view.posAtDOM(button)).from
      const shown = shownSections(view.state).find(({ section }) => section.line === line)
      if (shown) toggle(view, shown)
    }
    const button = iconButton('', 'chevronRight', () => {
      if (Date.now() - lastTouch < 500) return
      flip()
    })
    button.contentEditable = 'false'
    // A tap inside contentEditable focuses the editor and brings up the touch keyboard
    // unless touchend handles the tap before the browser commits it.
    let tap: { id: number; x: number; y: number } | undefined
    button.addEventListener(
      'touchstart',
      (event) => {
        if (event.touches.length !== 1) {
          tap = undefined
          return
        }
        const touch = event.touches[0]
        tap = { id: touch.identifier, x: touch.clientX, y: touch.clientY }
      },
      { passive: true },
    )
    button.addEventListener(
      'touchmove',
      (event) => {
        if (!tap) return
        const touch = [...event.changedTouches].find((t) => t.identifier === tap!.id)
        if (touch && Math.hypot(touch.clientX - tap.x, touch.clientY - tap.y) > 10) tap = undefined
      },
      { passive: true },
    )
    button.addEventListener('touchcancel', () => {
      tap = undefined
    })
    button.addEventListener(
      'touchend',
      (event) => {
        const start = tap
        tap = undefined
        if (!start) return
        const touch = [...event.changedTouches].find((t) => t.identifier === start.id)
        if (!touch || Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 10) return
        const wasFocused = view.hasFocus
        lastTouch = Date.now()
        event.preventDefault()
        event.stopPropagation()
        flip()
        if (!wasFocused && document.activeElement === view.contentDOM) view.contentDOM.blur()
      },
      { passive: false },
    )
    this.show(button)
    return button
  }
  override updateDOM(button: HTMLElement) {
    this.show(button)
    return true
  }
}

// Room below the text of an open block, in place of its closing tag.
export class SectionEnd extends WidgetType {
  override eq() {
    return true
  }
  override get estimatedHeight() {
    return 8
  }
  toDOM() {
    const end = document.createElement('div')
    end.className = 'folio-details-end'
    return end
  }
  override ignoreEvent() {
    return false
  }
}

const isInside = ({ head, to }: Section, { main }: EditorSelection) =>
  [main.anchor, main.head].some((pos) => pos > head && pos <= to)
// Where the caret goes from the text of a section that collapses.
const caretAfter = ({ doc }: EditorState, s: Section) =>
  s.code ? doc.lineAt(doc.lineAt(s.line).to + 1).to : s.head

/** Opens a section, or collapses it. */
export function toggle(view: EditorView, { section: s, open }: Shown) {
  const { selection } = view.state
  const effects: StateEffect<unknown>[] = [setOpen.of({ line: s.line, open: !open })]
  // The first lines of long code can be far above the screen.
  const top = view.documentTop + view.lineBlockAt(s.line).top
  if (open && s.code && top < view.scrollDOM.getBoundingClientRect().top + barSpace(view))
    effects.push(EditorView.scrollIntoView(s.line, { y: 'start' }))
  // At the end of a note CodeMirror would keep the end in view, pushing the title up.
  else if (!open) effects.push(view.scrollSnapshot())
  view.dispatch({
    effects,
    selection: open && isInside(s, selection) ? { anchor: caretAfter(view.state, s) } : undefined,
  })
}

/**
 * What it takes to show what was collapsed or opened elsewhere: in another tab, on another
 * device, or by the assistant. Where the owner writes, everything stays open.
 */
export function followFolds(
  state: EditorState,
  turned: ReadonlySet<string>,
  writing: boolean,
): TransactionSpec | undefined {
  const { sections, flipped } = state.field(folds)
  const changed = sections.list.filter((s) => {
    if (isKept(s, turned.has(s.key)) === flipped.includes(s.from)) return false
    const closes = s.open !== flipped.includes(s.from)
    return !(closes && writing && isInside(s, state.selection))
  })
  if (!changed.length) return
  const left = changed.find((s) => s.open !== flipped.includes(s.from) && isInside(s, state.selection))
  return {
    effects: changed.map((s) => setOpen.of({ line: s.line, open: s.open === flipped.includes(s.from) })),
    selection: left && { anchor: caretAfter(state, left) },
    // Only one of them can be shown in motion.
    annotations: changed.length > 1 ? Transaction.remote.of(true) : undefined,
  }
}

const follower = ViewPlugin.define((view) => {
  const { id } = view.state.facet(settings)().doc
  const destroy = watchFolds(id, () => {
    const change = followFolds(view.state, readFolds(id), view.hasFocus)
    if (!change) return
    const effects = Array.isArray(change.effects) ? change.effects : change.effects ? [change.effects] : []
    view.dispatch({ ...change, effects: [...effects, view.scrollSnapshot()] })
  })
  return { destroy }
})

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

const printsAll = ViewPlugin.define((view) => {
  const events = new AbortController()
  const print = (whole: boolean) => () => {
    view.dispatch({ effects: setPrinting.of(whole) })
    // Lays it out at once, before the browser takes its picture of the page.
    view.elementAtHeight(0)
  }
  window.addEventListener('beforeprint', print(true), events)
  window.addEventListener('afterprint', print(false), events)
  return { destroy: () => events.abort() }
})

export function folding(props: () => EditorProps): Extension {
  return [
    settings.of(props),
    folds,
    guard,
    frames,
    printsAll,
    EditorView.updateListener.of(({ state, startState }) => {
      const { id } = props().doc
      const changes = foldChanges(startState, state, () => readFolds(id))
      if (changes.length) keepFolds(id, changes)
    }),
    follower,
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
      ]),
    ),
    commandKeys({ fold: toggleAt(false), unfold: toggleAt(true) }),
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
