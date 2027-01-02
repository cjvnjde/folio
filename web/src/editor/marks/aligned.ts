import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import {
  ChangeSet,
  EditorSelection,
  EditorState,
  Facet,
  StateField,
  Transaction,
  type ChangeDesc,
  type Extension,
  type TransactionSpec,
} from '@codemirror/state'
import { readAlignedBlocks, type AlignedBlock, type AlignedBlocks } from '../text/alignment'
import { formatting } from '../text/presentation'
import { redraw } from '../text/reveal'
import { singleChange, type Filtered } from '../text/transactions'
import type { EditorProps } from '../types'

interface AlignedState {
  blocks: AlignedBlocks
  done: boolean
}

const settings = Facet.define<() => EditorProps, () => EditorProps>({ combine: (values) => values[0] })

function parsedTree(state: EditorState) {
  const whole = state.doc.length <= 1_000_000 ? ensureSyntaxTree(state, state.doc.length, 40) : null
  return whole ?? syntaxTree(state)
}

function read(state: EditorState): AlignedState {
  const tree = parsedTree(state)
  return { blocks: readAlignedBlocks(tree, state.doc), done: tree.length >= state.doc.length }
}

function mapBlocks({ list, tags }: AlignedBlocks, changes: ChangeDesc): AlignedBlocks {
  const start = (pos: number) => changes.mapPos(pos, 1)
  const end = (pos: number) => changes.mapPos(pos, -1)
  return {
    list: list
      .map((block) => ({
        ...block,
        from: start(block.from),
        to: end(block.to),
        body: start(block.body),
        end: end(block.end),
        tail: start(block.tail),
      }))
      .filter((block) => block.from < block.body && block.body <= block.end && block.tail <= block.to),
    tags: new Set([...tags].map(start)),
  }
}

const alignedField = StateField.define<AlignedState>({
  create: read,
  update(value, tr) {
    const { state } = tr
    const redrawn = tr.effects.some((effect) => effect.is(redraw))
    const parsing = !value.done && syntaxTree(tr.startState) !== syntaxTree(state)
    if (!tr.docChanged && !parsing && !redrawn) return value
    if (tr.docChanged || parsing) {
      const next = read(state)
      if (next.done || !tr.docChanged) return next
      return { blocks: mapBlocks(value.blocks, tr.changes), done: false }
    }
    return value
  },
})

/** Visible alignment wrappers in Live Preview. Empty in Source mode. */
export function shownAlignments(state: EditorState): readonly AlignedBlock[] {
  if (state.facet(settings)?.().source) return []
  return state.field(alignedField, false)?.blocks.list ?? []
}

/** Starting offsets of HTMLBlock nodes that are pure alignment wrapper tags in Live Preview. */
export function alignmentTags(state: EditorState): ReadonlySet<number> {
  if (state.facet(settings)?.().source) return new Set()
  return state.field(alignedField, false)?.blocks.tags ?? new Set()
}

/** All alignment blocks in the document, regardless of Live Preview vs Source mode. */
export function allAlignments(state: EditorState): readonly AlignedBlock[] {
  return state.field(alignedField, false)?.blocks.list ?? read(state).blocks.list
}

interface Gap {
  before: number | null
  after: number | null
}

function gapAt(state: EditorState, pos: number): Gap | undefined {
  if (!state.facet(formatting)) return
  const next = (to: number) => (to < state.doc.length ? to + 1 : null)
  for (const block of shownAlignments(state)) {
    if (pos < block.from) return
    if (pos >= block.from && pos < block.body) {
      return { before: block.from > 0 ? block.from - 1 : null, after: block.body }
    }
    if (pos > block.end && pos <= block.to) {
      return { before: block.end, after: next(block.to) }
    }
  }
}

/** Moves a caret out of hidden alignment wrapper tags in the direction of travel. */
export function leaveAlignmentGap(state: EditorState, pos: number, forward: boolean | null, old: number) {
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

const passes = (tr: Transaction) => tr.isUserEvent('select') && !tr.isUserEvent('select.search')

function select(tr: Transaction): Filtered {
  const state = tr.startState
  const { main } = tr.newSelection
  const pointer = tr.isUserEvent('select.pointer')
  const old = state.selection.main.head
  let { anchor, head } = main
  const everything = !main.empty && !pointer && head === state.doc.length
  if (!everything) head = leaveAlignmentGap(state, head, pointer ? null : head >= old, old)
  if (main.empty) anchor = head
  else if (anchor !== state.selection.main.anchor) anchor = leaveAlignmentGap(state, anchor, null, anchor)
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

function tagRanges(state: EditorState, block: AlignedBlock) {
  const { doc } = state
  const closing = doc.lineAt(block.to)
  const follows = block.to < doc.length && /\S/.test(doc.lineAt(block.to + 1).text)
  const openTo = block.body
  const closeFrom = !follows ? block.tail - 1 : closing.from - (block.tail < closing.from ? 1 : 0)
  return [
    { from: block.from, to: openTo },
    { from: Math.max(block.body, closeFrom), to: block.to },
  ]
}

function unwrapEmpty(state: EditorState, block: AlignedBlock): TransactionSpec {
  const { doc } = state
  // Remove the whole wrapper; keep a blank line if it was the entire document.
  const from = block.from
  const to = block.to
  const removeLineAbove = from > 0 && !doc.lineAt(from - 1).length
  const removeLineBelow = to < doc.length && !doc.lineAt(to + 1).length
  if (from === 0 && to === doc.length) {
    return {
      changes: { from, to, insert: '' },
      selection: { anchor: 0 },
      userEvent: 'delete.block',
      scrollIntoView: true,
    }
  }
  const start = removeLineAbove ? from - 1 : from
  const end = !removeLineAbove && removeLineBelow ? to + 1 : to
  return {
    changes: { from: start, to: end, insert: '' },
    selection: { anchor: Math.min(start, doc.length - (end - start)) },
    userEvent: 'delete.block',
    scrollIntoView: true,
  }
}

function edit(tr: Transaction): Filtered {
  const state = tr.startState
  const { doc } = state
  const { main } = state.selection
  const event = tr.annotation(Transaction.userEvent) ?? ''
  if (!/^(?:input|delete)(?:\.|$)/.test(event) && !event.startsWith('move')) return tr
  if (event.startsWith('input.ai') || event.startsWith('move')) return tr
  const formatted = !!state.facet(formatting)
  if (!formatted) return tr
  const blocks = shownAlignments(state)
  if (!blocks.length) return tr
  const change = singleChange(tr)
  const text = change?.insert ?? ''
  const go = (anchor: number): Filtered =>
    anchor === main.head ? [] : { selection: { anchor }, userEvent: 'select', scrollIntoView: true }

  if (change && main.empty && !text && /^delete\.(?:back|for)ward$/.test(event)) {
    const backward = event === 'delete.backward'
    const { head } = main
    const line = doc.lineAt(head)

    // Backspace at the very start of an aligned block's body.
    const starting = blocks.find((b) => b.body === head)
    if (backward && starting) {
      if (!doc.sliceString(starting.body, starting.end).trim()) return unwrapEmpty(state, starting)
      if (starting.from > 0) {
        const above = doc.lineAt(starting.from - 1)
        if (!above.length) {
          return {
            changes: { from: above.from, to: starting.from },
            selection: { anchor: head - (starting.from - above.from) },
            userEvent: event,
            scrollIntoView: true,
          }
        }
        return go(above.to)
      }
      return []
    }

    // Delete at the very end of an aligned block's body.
    const ending = blocks.find((b) => b.end === head)
    if (!backward && ending) {
      if (!doc.sliceString(ending.body, ending.end).trim()) return unwrapEmpty(state, ending)
      if (ending.to < doc.length) {
        const below = doc.lineAt(ending.to + 1)
        if (!below.length) {
          const to = below.to < doc.length ? below.to + 1 : below.to
          return {
            changes: { from: ending.to + 1, to },
            selection: { anchor: head },
            userEvent: event,
            scrollIntoView: true,
          }
        }
        return go(below.from)
      }
      return []
    }

    const gap = (backward ? head > line.from : head < line.to)
      ? undefined
      : gapAt(state, head + (backward ? -1 : 1))
    if (backward && gap) {
      const spare = !line.length && line.number < doc.lines && !/\S/.test(doc.line(line.number + 1).text)
      const before = leaveAlignmentGap(state, head - 1, false, head)
      return spare
        ? {
            changes: { from: head, to: head + 1 },
            selection: { anchor: before },
            userEvent: event,
            scrollIntoView: true,
          }
        : go(before)
    }
    if (!backward && gap) {
      const after = leaveAlignmentGap(state, head + 1, true, head)
      if (!line.length && head < doc.length) {
        return {
          changes: { from: head, to: head + 1 },
          selection: { anchor: Math.max(0, after - 1) },
          userEvent: event,
          scrollIntoView: true,
        }
      }
      return go(after)
    }
    return tr
  }

  // If a selection covers only the hidden gap between visible text and an aligned block, keep tags intact.
  if (change && change.from < change.to) {
    const gap = gapAt(state, change.from + 1)
    if (gap?.before === change.from && gap.after === change.to) {
      return text
        ? {
            changes: { from: change.from, to: change.from, insert: text },
            selection: { anchor: change.from + text.length },
            userEvent: event,
            scrollIntoView: tr.scrollIntoView,
          }
        : []
    }
  }

  // An edit that deletes one tag of an alignment wrapper removes its partner tag too,
  // so no orphan <div align="..."> or </div> is ever left behind.
  const rest: { from: number; to: number }[] = []
  for (const block of blocks) {
    const parts = tagRanges(state, block)
    let whole = false
    let touched = false
    tr.changes.iterChangedRanges((a, b) => {
      if (a <= block.from && b >= block.to) whole = true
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
  if (!shownAlignments(state).length || tr.annotation(Transaction.remote)) return tr
  if (state.selection.ranges.length !== 1 || tr.newSelection.ranges.length !== 1) return tr
  if (tr.docChanged) return edit(tr)
  return tr.selection && passes(tr) ? select(tr) : tr
})

/** Enables Live Preview tracking and editing guards for <div align="..."> blocks. */
export function alignment(props: () => EditorProps): Extension {
  return [settings.of(props), alignedField, guard]
}
