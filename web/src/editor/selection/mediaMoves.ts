import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import type { ChangeSet, EditorState, Text, TransactionSpec } from '@codemirror/state'
import { galleryAt, leaves, picturesOn } from '../media/gallery'
import { isMarkers } from '../text/lists'
import type { Span } from '../text/textChanges'
import { dropPlace, nowhere, putText, rowsAround, type Place, type Rows } from './moveBlocks'

// The text of pictures and other files that move, arrive or go away. mediaDrag.ts has the
// pointer, and room.ts shows the place meanwhile.

/** Where something goes: to a side of a picture, or between two lines. */
export type Goal = { beside: Span; before: boolean } | { place: Place }

/** What goes there: Markdown, and where that is in the note now, if it is in it. */
export interface Media {
  text: string
  source?: Span
}

/** The edit that puts something at its goal. */
export interface MediaMove {
  specs: TransactionSpec[]
  /** Where it is afterwards. */
  to: Span
}

const blank = (doc: Text, n: number) => !/[^ \t>]/.test(doc.line(n).text)

/** The gallery that a picture is part of. Nothing for a gallery as a whole. */
export function galleryAround(state: EditorState, { from, to }: Span) {
  const pictures = galleryAt(syntaxTree(state), state.doc, from)
  return pictures && to - from < pictures.at(-1)!.to - pictures[0].from ? pictures : null
}

/** The lines of a picture that has them for itself, or `nowhere` for one that shares its line. */
export function ownRows(state: EditorState, source: Span): Rows {
  const { doc } = state
  const line = doc.lineAt(source.from),
    end = doc.lineAt(source.to)
  const before = doc.sliceString(line.from, source.from)
  if (galleryAround(state, source) || !isMarkers(before) || doc.sliceString(source.to, end.to).trim())
    return nowhere
  const rows = { first: line.number, last: end.number }
  // The mark of an item stays when there is more in it.
  const item = /[^ \t>]/.test(before) && rowsAround(state, source)
  return item && item.last > rows.last ? nowhere : rows
}

// The part of its line that goes away with a picture.
function partOf(state: EditorState, source: Span): Span {
  const pictures = galleryAround(state, source)
  if (pictures) {
    const index = pictures.findIndex(({ from }) => from === source.from)
    return leaves(pictures, Math.max(0, index))
  }
  return withSpace(state, source)
}

// Takes a space along, so that the text around it doesn't keep two.
function withSpace({ doc }: EditorState, { from, to }: Span): Span {
  const line = doc.lineAt(from)
  const before = doc.sliceString(line.from, from),
    after = doc.sliceString(to, doc.lineAt(to).to)
  if (/(?:^|[ \t])$/.test(before) && /^[ \t]/.test(after)) return { from, to: to + 1 }
  if (/[ \t]$/.test(before) && !after && !isMarkers(before)) return { from: from - 1, to }
  return { from, to }
}

/** Puts media at a goal. Nothing when it is there already. */
export function putMedia(
  state: EditorState,
  { text, source }: Media,
  goal: Goal,
  userEvent: string,
): MediaMove | null {
  const rows = source ? ownRows(state, source) : nowhere
  const taken = source && rows === nowhere ? { rows, part: partOf(state, source) } : { rows }
  let to: Parameters<typeof putText>[2]
  if ('place' in goal) to = goal.place
  else {
    const { beside, before } = goal
    if (source && isBeside(state, source, beside, before)) return null
    to = before ? { at: beside.from, before: '', after: ' ' } : { at: beside.to, before: ' ', after: '' }
  }
  const { changes, from, numbers } = putText(state, text, to, taken)
  const spec: TransactionSpec = {
    changes,
    selection: { anchor: from, head: from + text.length },
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
    userEvent,
  }
  return { specs: [spec, ...numbers], to: { from, to: from + text.length } }
}

function isBeside(state: EditorState, source: Span, target: Span, before: boolean) {
  const [left, right] = before ? [source, target] : [target, source]
  return (
    source.from === target.from ||
    (left.to <= right.from && !/[^ \t]/.test(state.sliceDoc(left.to, right.from)))
  )
}

/** Whether two goals are the same. */
export function sameGoal(a: Goal | null, b: Goal | null) {
  if (!a || !b) return a === b
  if ('place' in a)
    return (
      'place' in b &&
      a.place.after === b.place.after &&
      a.place.prefix === b.place.prefix &&
      a.place.box?.from === b.place.box?.from
    )
  return 'beside' in b && a.beside.from === b.beside.from && a.before === b.before
}

/** The goal in a row of pictures for what goes in front of the picture with this index. */
export function goalIn(pictures: readonly Span[], index: number): Goal {
  const next = pictures[index]
  return next ? { beside: next, before: true } : { beside: pictures.at(-1)!, before: false }
}

/**
 * The same goal after edits, for something that arrives only then. `pos` is where the picture
 * or the end of the line is now that it goes to.
 */
export function goalAfter(state: EditorState, goal: Goal, pos: number): Goal | null {
  const isBeside = 'beside' in goal
  const beside = isBeside && rowAt(state, pos)?.find(({ from }) => from === pos)
  if (beside) return { beside, before: goal.before }
  // Without that picture, it goes below the line.
  const place = dropPlace(state, nowhere, state.doc.lineAt(pos).number, isBeside || !!goal.place.box, true)
  return place && { place }
}

/** What a move between lines changes around its two places, apart from the media itself. */
export interface Spacing {
  /** The new blank lines above and below the media. */
  above: number
  below: number
  /** The lines that go away at the old place, by their numbers. */
  gone: number[]
}

/** Counts the blank lines that a move adds and takes away, to show it before it is made. */
export function spacing(state: EditorState, { specs, to }: MediaMove, { after }: Place, rows: Rows): Spacing {
  const { doc } = state
  const changes = state.changes(specs[0].changes)
  const next = changes.apply(doc)
  const isIn = (n: number) => n >= rows.first && n <= rows.last
  // The blank lines from here on, up to the next line with text. The media itself is none.
  const run = (doc: Text, n: number, by: 1 | -1, skip = (_: number) => false) => {
    const found: number[] = []
    for (; n >= 1 && n <= doc.lines && (skip(n) || blank(doc, n)); n += by) if (!skip(n)) found.push(n)
    return { found, end: n }
  }
  const first = next.lineAt(to.from).number,
    last = next.lineAt(to.to).number
  const above = run(doc, after, -1, isIn),
    below = run(doc, after + 1, 1, isIn)
  const spaces = {
    above: Math.max(0, run(next, first - 1, -1).found.length - above.found.length),
    below: Math.max(0, run(next, last + 1, 1).found.length - below.found.length),
  }
  const gone: number[] = []
  for (let n = rows.first; n <= rows.last; n++) gone.push(n)
  if (gone.length) {
    const over = run(doc, rows.first - 1, -1),
      under = run(doc, rows.last + 1, 1)
    // Between the same two blocks, only the blank lines around the media count.
    if (above.end !== over.end) {
      const left = lineAfter(changes, doc, next, under.end) - lineAfter(changes, doc, next, over.end) - 1
      const blanks = [...under.found, ...over.found]
      gone.push(...blanks.slice(0, Math.max(0, blanks.length - left)))
    }
  }
  return { ...spaces, gone }
}

// The number that a line with text has after an edit. The ends of the note stay its ends.
function lineAfter(changes: ChangeSet, doc: Text, next: Text, n: number) {
  if (n < 1) return 0
  if (n > doc.lines) return next.lines + 1
  return next.lineAt(changes.mapPos(doc.line(n).from, 1)).number
}

/** The pictures of a line that can get others beside them. */
export const rowAt = (state: EditorState, pos: number) => picturesOn(syntaxTree(state), state.doc, pos)

// Tags that only hold a picture. Without it, nothing of them would be left.
const wrappers = /<\/?(?:a|center|div|figure|p|picture|source|span)\b[^>]*>/gi

// The lines of a block, with one of two blank lines around it.
function wholeLines({ doc }: EditorState, { from, to }: Span): Span {
  const line = doc.lineAt(from),
    end = doc.lineAt(to)
  const empty = (n: number) => n >= 1 && n <= doc.lines && !doc.line(n).text.trim()
  const collapse =
    (line.number === 1 || empty(line.number - 1)) && empty(end.number + 1) && end.number + 1 < doc.lines
  return end.number < doc.lines
    ? { from: line.from, to: (collapse ? doc.line(end.number + 1).to : end.to) + 1 }
    : { from: Math.max(0, line.from - 1), to: end.to }
}

// Remove a picture or another block, and what only belonged to it: its lines, its
// place in a gallery, or the space beside it in text. `block` is the table or the
// HTML that a picture is part of.
export function removeBlock(state: EditorState, part: Span, block?: Span): TransactionSpec {
  const { doc } = state
  const text = (from: number, to: number) => doc.sliceString(from, to)
  let { from, to } = part
  let within = block
  if (block && !(text(block.from, from) + text(to, block.to)).replace(wrappers, '').trim()) {
    ;({ from, to } = block)
    within = undefined
  }
  // A link around nothing but the picture.
  for (let node = syntaxTree(state).resolveInner(from, 1); node.parent; node = node.parent)
    if (node.name === 'Link' && text(node.from + 1, node.to).startsWith(text(from, to) + ']'))
      ({ from, to } = node)
  const before = text(doc.lineAt(from).from, from),
    after = text(to, doc.lineAt(to).to)
  const pictures = galleryAround(state, { from, to })
  if (pictures) within = { from: pictures[0].from, to: pictures.at(-1)!.to }
  const alone = /^[ \t]*(?:>[ \t]?)*$/.test(before) && !after.trim()
  const remove = pictures || !alone ? partOf(state, { from, to }) : wholeLines(state, { from, to })
  return {
    changes: remove,
    // Nothing can be typed inside a hidden block.
    selection: { anchor: within ? within.to - (remove.to - remove.from) : remove.from },
    annotations: isolateHistory.of('full'),
    userEvent: 'delete.block',
  }
}
