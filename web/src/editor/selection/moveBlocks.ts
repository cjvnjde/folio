import { isolateHistory } from '@codemirror/commands'
import {
  countColumn,
  type ChangeSpec,
  type EditorState,
  type Text,
  type TransactionSpec,
} from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import { isCallout } from '../../markdown/callouts'
import { footnoteTexts } from '../../markdown/footnotes'
import { mediaLine } from '../../markdown/grammar'
import { enclosing } from '../../markdown/nodes'
import { interrupts } from '../typing/edges'
import { sectionTags, setOpen, shownSections, type Shown } from '../folding/folds'
import { alignmentTags } from '../marks/aligned'
import { firstNumber, itemMarker, renumber, sibling } from '../typing/listIndent'
import { itemColumn } from '../text/lists'
import { namedTable } from '../charts/liveData'
import { blockNames } from '../text/presentation'
import { treeTo } from '../text/syntax'
import type { Span } from '../text/textChanges'

// Moves the selected blocks to another place in the note, also into or out of a
// callout, a list or a collapsible block. What moves are whole lines. Their quote marks
// and their indentation follow from the place, and blank lines keep them apart from what
// is around them. The pointer and the keys that ask for it are in selectionDrag.ts.

/** Whole lines of the note, by their numbers. */
export interface Rows {
  first: number
  last: number
}
/** The lines of something that isn't in the note yet, or is only a part of a line. */
export const nowhere: Rows = { first: 0, last: -1 }
/** A place between two lines. */
export interface Place {
  /** The line above it, or 0 at the top of the note. */
  after: number
  /** The callout, quote or list item that it is in. */
  box?: SyntaxNode
  /** The list that items join there. */
  list?: SyntaxNode
  /** What its lines start with. */
  prefix: string
}
/** An edit that moves something. */
export interface Move {
  /** The edit, and the new numbers of the lists that it changes. */
  specs: TransactionSpec[]
  /** Where a position in the moved lines goes. */
  map: (pos: number) => number
}

// A note as these rules see it.
interface Page {
  state: EditorState
  doc: Text
  tree: Tree
  sections: readonly Shown[]
}
const read = (state: EditorState): Page => ({
  state,
  doc: state.doc,
  tree: treeTo(state, state.doc.length),
  sections: shownSections(state),
})

// What is below a collapsed heading goes with it.
const isClosedHeading = ({ section, open }: Shown) => !open && !section.details && !section.code

const same = (a?: SyntaxNode, b?: SyntaxNode) => a?.from === b?.from && a?.to === b?.to && a?.name === b?.name
const rowOf = (doc: Text, pos: number) => doc.lineAt(pos).number
const within = (inner: Rows, outer: Rows) => inner.first >= outer.first && inner.last <= outer.last
const holds = ({ first, last }: Rows, n: number) => n >= first && n <= last

// Whether a line has nothing but quote marks. So does what is beyond the note.
const blank = (doc: Text, n: number) => n < 1 || n > doc.lines || !/[^ \t>]/.test(doc.line(n).text)
const quotes = (doc: Text, n: number) =>
  n < 1 || n > doc.lines ? 0 : /^[ \t>]*/.exec(doc.line(n).text)![0].replace(/[^>]/g, '').length

// The lines of a block. In a quote, the parser counts the empty line below a list or another
// quote to that.
function extent(doc: Text, { from, to, name = '' }: Span & { name?: string }): Rows {
  const first = rowOf(doc, from)
  let last = rowOf(doc, to)
  const inList = /^(?:ListItem|BulletList|OrderedList)$/.test(name)
  while (last > first && blank(doc, last) && (inList || quotes(doc, last) < quotes(doc, first))) last--
  return { first, last }
}

// The nearest line with text in one direction, passing over some rows. It can be beyond
// the note.
function nearest({ doc }: Page, n: number, by: 1 | -1, except?: Rows) {
  while (n >= 1 && n <= doc.lines && ((except && holds(except, n)) || blank(doc, n))) n += by
  return n
}

const headerEnd = ({ doc, tree }: Page) => {
  const first = tree.topNode.firstChild
  return first?.name === 'Frontmatter' ? rowOf(doc, first.to) : 0
}

// The quotes and list items that hold a line, from the outside in.
function boxesAt({ doc, tree }: Page, n: number) {
  if (n < 1 || n > doc.lines) return []
  const { from, text } = doc.line(n)
  const end = from + text.trimEnd().length
  const boxes: SyntaxNode[] = []
  let node: SyntaxNode | null = end > from ? tree.resolveInner(end, -1) : tree.resolve(from, 0)
  for (; node; node = node.parent) if (/^(?:Blockquote|ListItem)$/.test(node.name)) boxes.unshift(node)
  return boxes
}
// Those that go on beyond the rows.
const boxesAround = (page: Page, rows: Rows) =>
  boxesAt(page, rows.first).filter((box) => {
    const { first, last } = extent(page.doc, box)
    return last >= rows.last && (first < rows.first || last > rows.last)
  })

// The list item whose marker is on a line. In "- - text" it is the outer one.
const itemOn = (page: Page, n: number) =>
  boxesAt(page, n).find((box) => box.name === 'ListItem' && rowOf(page.doc, box.from) === n)

// Whether the rows are nothing but list items. With other blocks among them they don't join
// a list, whose next item could become a part of the last block.
function areItems(page: Page, rows: Rows) {
  if (rows === nowhere) return false
  for (let n = rows.first; n <= rows.last; n++) {
    if (blank(page.doc, n)) continue
    const item = boxesAt(page, n)
      .filter((box) => box.name === 'ListItem')
      .map((box) => extent(page.doc, box))
      .find((lines) => within(lines, rows))
    if (!item) return false
    n = item.last
  }
  return true
}

// What a line in these boxes starts with.
function prefixOf(doc: Text, boxes: readonly SyntaxNode[]) {
  let prefix = ''
  for (const box of boxes) {
    const { from, text } = doc.lineAt(box.from)
    prefix =
      box.name === 'ListItem'
        ? prefix.padEnd(itemColumn(doc, box))
        : prefix.padEnd(countColumn(text, 4, box.from - from)) + '> '
  }
  return prefix
}

// Takes a prefix off a line, as far as the line has it.
function strip(text: string, prefix: string) {
  for (const mark of prefix) {
    if (mark === '>') text = text.replace(/^[ \t]*>/, '')
    else text = text.replace(/^\t/, '    ').replace(/^ /, '')
  }
  return text
}

// The block of a line, inside the innermost of its boxes that is given.
function blockOn(page: Page, n: number, box?: SyntaxNode) {
  const { doc, tree } = page
  const { from, text } = doc.line(n)
  let node = tree.resolveInner(from + /^[ \t>]*/.exec(text)![0].length, 1)
  while (node.parent?.parent && !same(node.parent, box)) node = node.parent
  return node
}

// The paragraph that a line is a part of, outside of other blocks.
const paragraphOn = (page: Page, n: number) =>
  blank(page.doc, n)
    ? null
    : enclosing(
        page.tree.resolveInner(page.doc.line(n).from + page.doc.line(n).text.trimEnd().length, -1),
        (name) => name === 'Paragraph' || name === 'Task',
      )

// Collapsible blocks with their lines.
interface Fold {
  open: boolean
  first: number
  title: number
  /** The last line of the text inside, and the one where the hidden end begins. */
  end: number
  tail: number
  last: number
  depth: number
}
const foldsIn = ({ doc, sections }: Page): Fold[] =>
  sections.flatMap(({ section: { details, from, line, to }, open }) =>
    details
      ? {
          open,
          first: rowOf(doc, from),
          title: rowOf(doc, line),
          end: rowOf(doc, details.end),
          tail: rowOf(doc, details.tail),
          last: rowOf(doc, to),
          depth: details.depth,
        }
      : [],
  )
/** How many collapsible blocks a place is in. */
export const foldsAround = (state: EditorState, after: number) =>
  foldsIn(read(state)).filter(({ open, title, tail }) => open && after >= title && after < tail).length

// What belongs together without being one block: a table with the comment above it that names
// it, and the text of a footnote with its indented lines.
function together({ doc, tree }: Page): Rows[] {
  const texts = footnoteTexts(tree, doc).map((text) => extent(doc, text))
  const found = texts.filter(({ first, last }) => last > first)
  for (const node of tree.topNode.getChildren('Table'))
    if (namedTable(doc, node)) found.push(extent(doc, { from: node.prevSibling!.from, to: node.to }))
  return found
}

// What can be cut between two of its lines.
const divisible = /^(?:Document|Paragraph|Task|Blockquote|ListItem|BulletList|OrderedList)$/

/** The whole blocks that a part of the note touches. */
export const rowsAround = (state: EditorState, part: Span) => rowsOf(read(state), part)

function rowsOf(page: Page, { from, to }: Span): Rows | null {
  const { doc, tree, sections } = page
  let first = rowOf(doc, from),
    last = rowOf(doc, to)
  if (last > first && doc.line(last).from === to) last--
  // The properties stay at the top.
  first = Math.max(first, headerEnd(page) + 1)
  while (first < last && blank(doc, first)) first++
  while (last > first && blank(doc, last)) last--
  if (first > last || blank(doc, first)) return null
  const grow = (part: Rows) => {
    first = Math.min(first, part.first)
    last = Math.max(last, part.last)
  }
  const folds = foldsIn(page),
    joined = together(page)
  for (let before = ''; before !== `${first} ${last}`;) {
    before = `${first} ${last}`
    for (const pos of [doc.line(first).from, doc.line(last).to])
      for (let node: SyntaxNode | null = tree.resolve(pos, 0); node; node = node.parent)
        if (!divisible.test(node.name) && node.from < pos && node.to > pos) grow(extent(doc, node))
    // A list item takes along what is below it, and a callout goes with its title.
    for (const box of boxesAt(page, first)) {
      const rows = extent(doc, box)
      const whole = rows.first === first && (box.name === 'ListItem' || isCallout(doc, box))
      if (whole || (rows.last < last && !itemOn(page, first))) grow(rows)
    }
    for (const box of boxesAt(page, last)) {
      const rows = extent(doc, box)
      if (rows.first > first || (rows.first === first && box.name === 'ListItem')) grow(rows)
    }
    for (const fold of folds)
      if (first <= fold.last && last >= fold.first && !(first > fold.title && last < fold.tail)) grow(fold)
    for (const rows of joined) if (first <= rows.last && last >= rows.first) grow(rows)
    // So does what is hidden below a collapsed heading.
    for (const { section } of sections.filter(isClosedHeading))
      if (holds({ first, last }, rowOf(doc, section.line))) grow({ first, last: rowOf(doc, section.to) })
  }
  while (last > first && blank(doc, last)) last--
  return { first, last }
}

/** The blocks of the selection, or the one with the caret. */
export function selectedRows(state: EditorState) {
  const { ranges, main } = state.selection
  return ranges.length > 1 ? null : rowsOf(read(state), main)
}

// Where the text of a line begins, after its markers.
const textStart = ({ from, text }: { from: number; text: string }) =>
  from +
  /^[ \t>]*(?:(?:[-+*]|\d{1,9}[.)]|#{1,6})[ \t]+(?:\[[ xX]?\][ \t]+)?)?(?:\[![\w-]+\][ \t]*)?/.exec(text)![0]
    .length

/**
 * The blocks to move when the selection is dragged. Nothing for a part of one block, such
 * as some words, which moves as text.
 */
export function draggedRows(state: EditorState): Rows | null {
  const { from, to, empty } = state.selection.main
  const rows = empty ? null : selectedRows(state)
  if (!rows) return null
  const page = read(state),
    { doc } = page
  // A part of code or of a table.
  for (let node: SyntaxNode | null = page.tree.resolve(from, 1); node; node = node.parent)
    if (!divisible.test(node.name) && node.from <= from && node.to >= to)
      if (node.from < from || node.to > to) if (rowOf(doc, node.from) < rowOf(doc, node.to)) return null
  const first = nearest(page, rowOf(doc, from), 1),
    last = nearest(page, doc.lineAt(to).from === to ? rowOf(doc, to) - 1 : rowOf(doc, to), -1)
  if (last < first) return null
  const whole =
    from <= textStart(doc.line(first)) && to >= doc.line(last).from + doc.line(last).text.trimEnd().length
  if (whole) return rows
  const paragraph = paragraphOn(page, first)
  return first === last || (paragraph && same(paragraph, paragraphOn(page, last) ?? undefined)) ? null : rows
}

// Blocks that are only drawn outside of lists and quotes, and collapsible blocks.
function needsRoot({ doc, tree }: Page, rows: Rows) {
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    const { first, last } = extent(doc, node)
    if (last < rows.first || first > rows.last) continue
    if (/^(?:HTMLBlock|CommentBlock|FrameBlock|FrameCode|DisplayMath)$/.test(node.name)) return true
    const info = node.name === 'FencedCode' && node.getChild('CodeInfo')
    const name = info ? doc.sliceString(info.from, info.to).trim() : ''
    if (/^(?:mermaid|html-embed)\b/i.test(name) || blockNames.has(name || '-')) return true
  }
  return false
}

const columnOf = ({ state }: Page, item: SyntaxNode) => itemMarker(state, item).column

// The place of an item beside another one, in the same list.
function beside(page: Page, item: SyntaxNode, after: number): Place {
  const boxes = boxesAt(page, rowOf(page.doc, item.from))
  const outer = boxes.slice(
    0,
    boxes.findIndex((box) => same(box, item)),
  )
  const prefix = prefixOf(page.doc, outer).padEnd(columnOf(page, item))
  return { after, prefix, box: outer.at(-1), list: item.parent! }
}
const inBoxes = ({ doc }: Page, after: number, boxes: readonly SyntaxNode[]): Place => ({
  after,
  prefix: prefixOf(doc, boxes),
  box: boxes.at(-1),
})

// Where items join the list around a place. Of the levels that end there, they take the one
// that is closest to their own.
function inList(page: Page, rows: Rows, after: number): Place | null {
  const { doc } = page
  const above = nearest(page, after, -1, rows),
    below = nearest(page, after + 1, 1, rows)
  const lower = below <= doc.lines ? itemOn(page, below) : undefined
  const ended = boxesAt(page, above).filter(
    (box) => box.name === 'ListItem' && !(below <= doc.lines && holds(extent(doc, box), below)),
  )
  const level = lower ? columnOf(page, lower) : 0
  const choices = ended
    .filter((item) => columnOf(page, item) >= level)
    .map((item) => ({ item, place: beside(page, item, above) }))
  if (lower && !choices.some(({ item }) => columnOf(page, item) === level))
    choices.push({ item: lower, place: beside(page, lower, below - 1) })
  const own = columnOf(page, itemOn(page, rows.first)!)
  const away = ({ item }: { item: SyntaxNode }) => Math.abs(columnOf(page, item) - own)
  choices.sort((a, b) => away(a) - away(b))
  return choices[0]?.place ?? null
}

// Whether the rows are at this place already.
function stays(page: Page, rows: Rows, { after, box, list }: Place) {
  const above = nearest(page, after, -1, rows),
    below = nearest(page, after + 1, 1, rows)
  if (above >= rows.first || below <= rows.last) return false
  const item = itemOn(page, rows.first)
  return same(box, boxesAround(page, rows).at(-1)) && (!list || same(list, item?.parent ?? undefined))
}

/**
 * The place for rows that are dropped after a line. `over` says whether the pointer is over
 * the line above that place, and not below it. Nothing where the rows already are. What is
 * `bare` never becomes an item of a list, also when it was the text of one.
 */
export function dropPlace(
  state: EditorState,
  rows: Rows,
  after: number,
  over: boolean,
  bare = false,
): Place | null {
  const page = read(state),
    { doc, tree } = page
  const place = settle()
  return place && !(place.after >= rows.first && place.after < rows.last) && !stays(page, rows, place)
    ? place
    : null

  function settle(): Place | null {
    after = Math.max(after, headerEnd(page))
    // Out of what can't be cut, to its nearer end.
    const leave = ({ first, last }: Rows) => {
      if (after < first || after >= last) return
      after = after - first + 1 < last - after ? first - 1 : last
      over = false
    }
    if (after >= 1)
      for (let node: SyntaxNode | null = tree.resolve(doc.line(after).to, 0); node; node = node.parent)
        if (
          !divisible.test(node.name) &&
          !sectionTags(state).has(node.from) &&
          !alignmentTags(state).has(node.from)
        )
          leave(extent(doc, node))
    together(page).forEach(leave)
    for (const { open, first, title, end, tail, last } of foldsIn(page)) {
      if (after >= first && after < title) after = first - 1
      else if (after >= title && after < last && !open) after = last
      else if (after >= tail && after <= last && open) after = over ? end : last
      else continue
      over = false
    }
    for (const { section } of page.sections.filter(isClosedHeading))
      if (holds(extent(doc, { from: section.line, to: section.to - 1 }), after))
        after = rowOf(doc, section.to)
    if (after >= rows.first && after < rows.last) return null
    const above = boxesAt(page, after).filter((box) => !within(extent(doc, box), rows))
    const around = above.filter((box) => extent(doc, box).last > after)
    if (needsRoot(page, rows)) {
      const [box] = over ? above : around
      if (box) leave(extent(doc, box.name === 'ListItem' ? box.parent! : box))
      return inBoxes(page, after, [])
    }
    if (!bare && areItems(page, rows)) {
      const place = inList(page, rows, after)
      if (place) return place
    }
    const next = after < doc.lines && itemOn(page, after + 1)
    const joins = over || (next && above.some(({ name }) => name === 'ListItem'))
    return inBoxes(page, after, joins ? above : around)
  }
}

/** The place one step up or down, into or out of a callout or a collapsible block. */
export function stepPlace(state: EditorState, rows: Rows, down: boolean): Place | null {
  const page = read(state),
    { doc } = page
  const by = down ? 1 : -1
  const beyond = ({ first, last }: Rows) => (down ? last : first - 1)
  const own = boxesAround(page, rows),
    box = own.at(-1)
  const items = areItems(page, rows)
  const item = down
    ? boxesAt(page, rows.last).find((one) => one.name === 'ListItem' && within(extent(doc, one), rows))
    : itemOn(page, rows.first)
  if (items && item) {
    const next = sibling(item, by) ?? (box?.name === 'ListItem' ? box : null)
    if (next) return beside(page, next, beyond(extent(doc, next)))
  }
  const n = nearest(page, down ? rows.last + 1 : rows.first - 1, by)

  if (box) {
    const { first, last } = extent(doc, box)
    const leaving = !holds({ first, last }, n) || (n === first && isCallout(doc, box))
    if (box.name === 'Blockquote' && leaving) return inBoxes(page, beyond({ first, last }), own.slice(0, -1))
    if (
      box.name === 'ListItem' &&
      (leaving || (!down && extent(doc, blockOn(page, n, box)).first === first))
    ) {
      const next = sibling(box, by)
      const list = extent(doc, box.parent!)
      if (!next) return inBoxes(page, beyond(list), own.slice(0, -1))
      const place = extent(doc, next)
      const after = down ? extent(doc, blockOn(page, place.first, next)).last : place.last
      return inBoxes(page, after, [...own.slice(0, -1), next])
    }
  } else {
    const folds = foldsIn(page)
    const around = folds.findLast(({ title, tail }) => rows.first > title && rows.last < tail)
    if (around && (n <= around.title || n >= around.tail)) return inBoxes(page, beyond(around), [])
    if (n <= headerEnd(page) || n > doc.lines) return null
    const fold = folds.find(({ first, last }) => n === (down ? first : last))
    if (fold) return inBoxes(page, fold.open ? (down ? fold.title : fold.end) : beyond(fold), [])
    const closed = folds.find((fold) => !fold.open && holds(fold, n))
    if (closed) return inBoxes(page, beyond(closed), [])
    for (const { section } of page.sections.filter(isClosedHeading)) {
      const hidden = extent(doc, { from: section.line, to: section.to })
      if (holds(hidden, n)) return inBoxes(page, beyond(hidden), [])
    }
    const joined = together(page).find((rows) => holds(rows, n))
    if (joined) return inBoxes(page, beyond(joined), [])
  }

  // The rows of one paragraph change places one by one.
  const paragraph = paragraphOn(page, rows.first)
  if (paragraph && same(paragraph, paragraphOn(page, n) ?? undefined))
    return inBoxes(page, down ? n : n - 1, own)
  const next = blockOn(page, n, box)
  if (isCallout(doc, next) && !needsRoot(page, rows))
    return inBoxes(page, down ? extent(doc, next).first : extent(doc, next).last, [...own, next])
  if (next.name.endsWith('List') && items) {
    const other = next.getChildren('ListItem').at(down ? 0 : -1)!
    return beside(page, other, beyond(extent(doc, other)))
  }
  const after = beyond(extent(doc, next))
  // The title of a callout and the text right below it are one paragraph to the parser.
  const titled = !down && !!box && isCallout(doc, box) && after < rowOf(doc, box.from)
  return inBoxes(page, titled ? after + 1 : after, own)
}

// A list with blank lines between its items.
function isLoose({ doc }: Page, list: SyntaxNode) {
  const [, ...rest] = list.getChildren('ListItem')
  return rest.some((item) => blank(doc, rowOf(doc, item.from) - 1))
}

// The lines of the rows without what they start with at their place.
function bareLines(page: Page, rows: Rows) {
  const { doc } = page
  const prefix = prefixOf(doc, boxesAround(page, rows))
  const lines: string[] = []
  for (let n = rows.first; n <= rows.last; n++) lines.push(strip(doc.line(n).text, prefix))
  // Indented code needs its spaces.
  let lead = blockOn(page, rows.first).name === 'CodeBlock' ? 0 : /^[ \t]*/.exec(lines[0])![0].length
  return lines.map((text) => {
    const space = /^[ \t]*/.exec(text)![0].length
    if (space < lead && /^[ \t]*(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/.test(text)) lead = space
    return text.slice(Math.min(space, lead))
  })
}

// The number that the first of the rows gets when no other item of its list comes before it.
function firstOf({ state, doc }: Page, rows: Rows, { after, list }: Place) {
  if (list?.name !== 'OrderedList') return 1
  const items = list.getChildren('ListItem').map((item) => extent(doc, item))
  return items.some((one) => one.last <= after && !within(one, rows)) ? undefined : firstNumber(state, list)
}

// Gives the number of the first item to the one that comes first without the rows.
function nextFirst({ state, doc }: Page, rows: Rows, item?: SyntaxNode) {
  const list = item?.parent
  const kept = list?.getChildren('ListItem').find((one) => !within(extent(doc, one), rows))
  const number = list && firstNumber(state, list)
  if (!item || !kept || sibling(item, -1) || number === undefined) return []
  const { from, digits } = itemMarker(state, kept)
  return [{ from, to: from + digits.length, insert: String(number) }]
}

/** What goes to another place, and what goes away from its old one. */
interface Load {
  lines: string[]
  /** The lines that go away, or `nowhere`. */
  rows: Rows
  /** A part of a line that goes away instead. */
  part?: Span
  /** See `dropPlace`. */
  bare?: boolean
}

// The deletion of what goes away. `plain` text can be a part of the paragraph around it.
function leaving(page: Page, { rows, part }: Load, plain: boolean) {
  if (rows === nowhere) return part ? [part] : []
  const item = itemOn(page, rows.first)
  // What was around it can come together, such as the other items of a list.
  const first = nextFirst(page, rows, item)
  const joins = item ? (!!sibling(item, -1) || first[0]?.insert === '1') && areItems(page, rows) : plain
  return [removal(page, rows, joins), ...first]
}

// Writes a load at its place. Tells where its first line starts there.
function putAt(page: Page, load: Load, place: Place) {
  const { doc } = page
  const { lines, rows, bare } = load
  const { prefix, box, list } = place
  // An empty last line is only the line break that ends the note. It stays the end.
  const ended = place.after === doc.lines && doc.lines > 1 && !doc.line(doc.lines).length
  const after = ended ? place.after - 1 : place.after
  const item = itemOn(page, rows.first)
  const text = lines.map((line) => (line ? prefix + line : prefix.trimEnd())).join('\n')
  const above = nearest(page, after, -1, rows),
    below = nearest(page, after + 1, 1, rows)
  const inside = (n: number) => !!box && holds(extent(doc, box), n)
  // A blank line between these rows and the one above or below them.
  const gap = (n: number) => (inside(n) ? prefix.trimEnd() : '') + '\n'

  // Which neighbors need none.
  const paragraph = item ? null : paragraphOn(page, rows.first)
  const plain = bare || (!!paragraph && same(paragraph, paragraphOn(page, rows.last) ?? undefined))
  const media = lines.length === 1 && mediaLine.test(lines[0])
  // Rows stay in one paragraph with their neighbors, or go between two of another one.
  const beforeIt = plain && above >= 1 ? paragraphOn(page, above) : null,
    behindIt = plain && below <= doc.lines ? paragraphOn(page, below) : null
  const between = !!beforeIt && !!behindIt && same(beforeIt, behindIt)
  const home = same(box, boxesAround(page, rows).at(-1))
  const own = (other: SyntaxNode | null) => home && !!other && same(other, paragraph ?? undefined)
  const loose = !!list && isLoose(page, list)
  const tight = {
    above:
      above === headerEnd(page) ||
      (list
        ? !loose
        : between ||
          own(beforeIt) ||
          (media && box?.name === 'ListItem') ||
          (!!box &&
            isCallout(doc, box) &&
            rowOf(doc, box.from) === above &&
            (plain || interrupts.test(lines[0])))),
    below: list
      ? !loose && (!!itemOn(page, below) || holds(extent(doc, list), below))
      : between || own(behindIt) || (media && box?.name === 'ListItem' && !!itemOn(page, below)),
  }

  const remove = leaving(page, load, plain)
  let changes: { from: number; to?: number; insert?: string }[]
  let start: number
  const empty = foldsIn(page).some(({ title, last }) => above === title && below === last)
  if (empty) {
    // The first text of a collapsible block takes the place of its empty lines.
    const from = doc.line(above).to
    changes = [...remove, { from, to: doc.line(below).from, insert: `\n\n${text}\n\n` }]
    start = page.state.changes(remove).mapPos(from, -1) + 2
  } else if (above < rows.first && below > rows.last) {
    // Only blank lines are between the two places.
    const from = above >= 1 ? doc.line(above).to : 0,
      to = below <= doc.lines ? doc.line(below).from : doc.line(Math.max(rows.last, after)).to
    const before = above >= 1 ? '\n' + (tight.above ? '' : gap(above)) : ''
    const behind = below <= doc.lines ? '\n' + (tight.below ? '' : gap(below)) : ''
    changes = [{ from, to, insert: before + text + behind }]
    start = from + before.length
  } else {
    const at = after ? doc.line(after).to : 0
    const before = after ? '\n' + (blank(doc, after) || tight.above ? '' : gap(after)) : ''
    const spaced = blank(doc, after + 1) || tight.below ? '' : gap(after + 1)
    const behind = after ? (spaced ? '\n' + spaced.slice(0, -1) : '') : '\n' + spaced
    changes = [...remove, { from: at, insert: before + text + behind }]
    start = page.state.changes(remove).mapPos(at, -1) + before.length
  }
  return { changes, start }
}

/** Moves rows to another place. What is selected of them stays so. */
export function moveRows(
  state: EditorState,
  rows: Rows,
  place: Place,
  userEvent: string,
  selected: { anchor: number; head: number } = state.selection.main,
): Move {
  const page = read(state),
    { doc } = page
  const { prefix } = place
  const lines = bareLines(page, rows)
  // Right below a paragraph only "1." starts a list, so these can't wait for the other numbers.
  const count =
    itemOn(page, rows.first)?.parent?.name === 'OrderedList' ? firstOf(page, rows, place) : undefined
  if (count !== undefined) lines[0] = lines[0].replace(/^\d+/, String(count))
  const { changes, start } = putAt(page, { lines, rows }, place)

  const starts: number[] = []
  let length = 0
  for (const line of lines) {
    starts.push(length)
    length += (line ? prefix.length + line.length : prefix.trimEnd().length) + 1
  }
  const map = (pos: number) => {
    // What is collapsed holds no end of a selection.
    for (const { section, open } of page.sections)
      if (!open && holds(rows, rowOf(doc, section.line)) && pos > section.head && pos <= section.to)
        pos = section.head
    const line = doc.lineAt(Math.min(Math.max(pos, doc.line(rows.first).from), doc.line(rows.last).to))
    const i = line.number - rows.first
    const cut = line.length - lines[i].length
    return start + starts[i] + (lines[i] ? prefix.length + Math.max(0, pos - line.from - cut) : 0)
  }
  // Positions beyond the rows go to their ends.
  const clamp = (pos: number) =>
    map(Math.min(Math.max(pos, doc.line(rows.first).from), doc.line(rows.last).to))
  const { anchor, head } = selected
  const spec: TransactionSpec = {
    changes,
    selection: { anchor: clamp(anchor), head: clamp(head) },
    // A section stays open or closed.
    effects: page.sections
      .filter(({ section }) => holds(rows, rowOf(doc, section.line)))
      .map(({ section, open }) => setOpen.of({ line: lineStart(section.line), open })),
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
    userEvent,
  }
  function lineStart(pos: number) {
    return start + starts[rowOf(doc, pos) - rows.first]
  }
  return { specs: [spec, ...numbers(page, spec, rows, place, start)], map: clamp }
}

/**
 * Puts text at a place, or right into a line at a position. It is new, or `taken` goes away for
 * it: whole lines or a part of one. Tells where the text begins afterwards.
 */
export function putText(
  state: EditorState,
  text: string,
  to: Place | { at: number; before: string; after: string },
  taken: Pick<Load, 'rows' | 'part'>,
) {
  const page = read(state)
  let changes: ChangeSpec[], from: number
  if ('at' in to) {
    const remove = leaving(page, { lines: [], ...taken }, true)
    changes = [...remove, { from: to.at, insert: to.before + text + to.after }]
    from = state.changes(remove).mapPos(to.at, -1) + to.before.length
  } else {
    const put = putAt(page, { lines: text.split('\n'), ...taken, bare: true }, to)
    changes = put.changes
    from = put.start + to.prefix.length
  }
  return { changes, from, numbers: numbers(page, { changes }, taken.rows) }
}

/**
 * What to delete when rows go away. One of two blank lines goes with them, and one stays
 * where Markdown would join what is around them.
 */
function removal({ doc, tree }: Page, { first, last }: Rows, joined: boolean) {
  const above = first - 1,
    below = last + 1
  const from = doc.line(first).from,
    to = doc.line(last).to
  // The note ends as it did, with a line break or without one: at its end, the blank line
  // above the rows is the one that goes.
  if (last === doc.lines) {
    const start = above >= 1 && blank(doc, above) ? doc.line(above).from : from
    return { from: Math.max(0, start - 1), to }
  }
  if (blank(doc, above) && blank(doc, below)) {
    // The end of a quote has no empty line.
    if (above >= 1 && (below === doc.lines || quotes(doc, above) > quotes(doc, below)))
      return { from: doc.line(above).from, to: to + 1 }
    return { from, to: below < doc.lines ? doc.line(below).to + 1 : to + 1 }
  }
  if (!joined && !blank(doc, above) && !blank(doc, below)) {
    const { text } = doc.line(below)
    const end = tree.resolveInner(doc.line(above).to, -1)
    const open = enclosing(end, (name) => /^(?:Paragraph|Task|Table|HTMLBlock)$/.test(name))
    const mark = /^[ \t>]*/.exec(text)![0]
    if (open && !interrupts.test(text.slice(mark.length)))
      return { from, to, insert: quotes(doc, above) ? mark.trimEnd() : '' }
  }
  return { from, to: to + 1 }
}

// Counts the items of the lists anew that lost or got some.
// Without a place, nothing of the rows is an item any more.
function numbers(page: Page, spec: TransactionSpec, rows: Rows, place?: Place, start = 0) {
  const { state } = page
  const item = itemOn(page, rows.first)
  if (item?.parent?.name !== 'OrderedList' && place?.list?.name !== 'OrderedList') return []
  const tr = state.update(spec),
    next = tr.state
  const found: { at: number; number: number | undefined }[] = []
  // A list is known by an item of it that stays.
  const add = (list: SyntaxNode | null | undefined) => {
    const kept = list?.getChildren('ListItem').find((one) => !within(extent(page.doc, one), rows))
    if (list?.name === 'OrderedList' && kept)
      found.push({ at: tr.changes.mapPos(itemMarker(state, kept).from, 1), number: firstNumber(state, list) })
  }
  add(place?.list)
  add(item?.parent)
  if (item && place && place.list?.name !== 'OrderedList')
    found.push({ at: start + place.prefix.length, number: 1 })
  const tree = treeTo(next, next.doc.length)
  const changes = new Map<number, { from: number; to: number; insert: string }>()
  for (const { at, number } of found) {
    const list = enclosing(tree.resolveInner(at, 1), (name) => name === 'ListItem')?.parent
    if (number !== undefined && list?.name === 'OrderedList')
      for (const change of renumber(next, list, number))
        if (!changes.has(change.from)) changes.set(change.from, change)
  }
  return changes.size ? [{ changes: [...changes.values()], sequential: true }] : []
}
