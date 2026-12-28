import { countColumn, type EditorState, type StateCommand } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { enclosing, isOwnBlock } from '../../markdown/nodes'
import { itemColumn } from '../text/lists'
import { formatting } from '../text/presentation'
import { treeTo } from '../text/syntax'

const same = (a: SyntaxNode, b: SyntaxNode) => a.from === b.from && a.to === b.to && a.name === b.name

// The item before or after this one. A quoted list has quote marks in between.
export function sibling(node: SyntaxNode, dir: 1 | -1) {
  let next = dir > 0 ? node.nextSibling : node.prevSibling
  while (next?.name === 'QuoteMark') next = dir > 0 ? next.nextSibling : next.prevSibling
  return next?.name === 'ListItem' ? next : null
}

const outer = (node: SyntaxNode) => enclosing(node.parent, (name) => name === 'ListItem')

// The list item that owns the line of pos, unless that line is code or a table.
function itemAt(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos)
  const at = line.from + /^(?:[ \t]*>?)*/.exec(line.text)![0].length
  const node = treeTo(state, state.doc.length).resolveInner(at, 1)
  const found = enclosing(node, (name) => name === 'ListItem' || isOwnBlock(name))
  return found?.name === 'ListItem' ? found : null
}

// The selected items of one list. An item that holds part of the selection in
// a nested list stands for that whole list.
function selectedItems(state: EditorState) {
  const { from, to } = state.selection.main
  let first = itemAt(state, from),
    last = itemAt(state, Math.max(from, to - 1))
  const depth = (node: SyntaxNode) => {
    let n = 0
    for (let up = node.parent; up; up = up.parent) n++
    return n
  }
  while (first && last && !same(first.parent!, last.parent!)) {
    if (depth(first) > depth(last)) first = outer(first)
    else last = outer(last)
  }
  if (!first || !last) return null
  const items = [first]
  for (let next = first; !same(next, last);) {
    const after = sibling(next, 1)
    if (!after) return null
    items.push((next = after))
  }
  return items
}

// Where the marker of an item is. The parser counts spaces that go beyond the
// text of the outer item to the item itself.
export function itemMarker(state: EditorState, item: SyntaxNode) {
  const line = state.doc.lineAt(item.from)
  const [, space, digits] = /^([ \t]*)(\d{1,9}(?=[.)]))?/.exec(line.text.slice(item.from - line.from))!
  const from = item.from + space.length
  return { from, digits, column: countColumn(line.text, 4, from - line.from) }
}

// New numbers for items, by the position of their digits.
type Numbers = Map<number, { to: number; insert: string }>

// Numbers the items from start. Stops at the first one that has no number.
function number(state: EditorState, items: Iterable<SyntaxNode>, start: number, numbers: Numbers) {
  for (const item of items) {
    const { from, digits } = itemMarker(state, item)
    if (digits === undefined) return
    numbers.set(from, { to: from + digits.length, insert: String(start++) })
  }
}

function* after(item: SyntaxNode) {
  for (let next = sibling(item, 1); next; next = sibling(next, 1)) yield next
}

const numberOf = (state: EditorState, item: SyntaxNode) => {
  const { digits } = itemMarker(state, item)
  return digits === undefined ? undefined : Number(digits)
}

/** The first number of a list that counts up. Nothing for a list like "1. 1. 1.". */
export function firstNumber(state: EditorState, list: SyntaxNode) {
  const found = list.getChildren('ListItem').map((item) => numberOf(state, item))
  const [first] = found
  return first !== undefined && found.every((number, i) => number === first + i) ? first : undefined
}

/** The numbers of a list that aren't what they are when it counts up from a start. */
export function renumber(state: EditorState, list: SyntaxNode, start: number) {
  const numbers: Numbers = new Map()
  number(state, list.getChildren('ListItem'), start, numbers)
  return [...numbers]
    .map(([from, change]) => ({ from, ...change }))
    .filter(({ from, to, insert }) => state.sliceDoc(from, to) !== insert)
}

/** By how many columns lines move, by their number. */
export type Shifts = Map<number, number>

/** Moves lines. Each keeps as much of its indentation as fits, tabs included. */
export function shiftLines({ doc }: EditorState, shifts: Shifts) {
  const changes: { from: number; to: number; insert: string }[] = []
  for (const [n, shift] of shifts) {
    const line = doc.line(n)
    const start = /^(?:[ \t]{0,3}>[ \t]?)*/.exec(line.text)![0].length
    const end = start + /^[ \t]*/.exec(line.text.slice(start))![0].length
    if (!shift || end === line.length) continue
    const target = countColumn(line.text, 4, end) + shift
    let kept = end
    while (kept > start && countColumn(line.text, 4, kept) > target) kept--
    const insert = ' '.repeat(Math.max(0, target - countColumn(line.text, 4, kept)))
    changes.push({ from: line.from + kept, to: line.from + end, insert })
  }
  return changes
}

/**
 * Moves what is below the text of the item at a position when it gets this marker. It stays
 * below that in the list, or comes out of the list with it.
 */
export function shiftChildren(state: EditorState, pos: number, marker: string, shifts: Shifts) {
  const { doc } = state
  const line = doc.lineAt(pos)
  const item = enclosing(
    treeTo(state, doc.lineAt(pos).to).resolveInner(pos, 1),
    (name) => name === 'ListItem',
  )
  if (!item || doc.lineAt(item.from).number !== line.number) return
  const { column } = itemMarker(state, item)
  const listed = /^(?:-|\d+\.) /.exec(marker)?.[0].length ?? 0
  const shift = column + listed - itemColumn(doc, item)
  for (let child = item.firstChild; child; child = child.nextSibling) {
    const first = child.name.endsWith('List') && !listed ? child.getChild('ListItem') : null
    const by = first ? column - itemMarker(state, first).column : shift
    const last = doc.lineAt(child.to).number
    for (let n = Math.max(line.number + 1, doc.lineAt(child.from).number); n <= last; n++)
      shifts.set(n, (shifts.get(n) ?? 0) + by)
  }
}

// Moves the lines of the items by this many columns.
function move(state: EditorState, items: SyntaxNode[], shift: number, numbers: Numbers) {
  const { doc } = state
  const first = doc.lineAt(items[0].from).number
  const last = doc.lineAt(items[items.length - 1].to).number
  const lines = Array.from({ length: last - first + 1 }, (_, i): [number, number] => [first + i, shift])
  // The indentation of a line goes before the new number behind it.
  const changes = shiftLines(state, new Map(lines))
  for (const [from, change] of numbers) changes.push({ from, ...change })
  const set = state.changes(changes.sort((a, b) => a.from - b.from))
  return { changes: set, selection: state.selection.map(set, 1), scrollIntoView: true }
}

// Tab makes the selected items children of the item above them. They line up
// with its text, which is what Markdown takes for a nested list, and numbered
// items count on from that list or start at one.
export const indentItems: StateCommand = ({ state, dispatch }) => {
  const items = selectedItems(state)
  if (!items) return false
  const first = items[0],
    above = sibling(first, -1)
  // The first item of a list has nothing to go under.
  if (!above) return true
  const shift = itemColumn(state.doc, above) - itemMarker(state, first).column
  if (shift <= 0) return true
  const numbers: Numbers = new Map()
  const old = numberOf(state, first)
  if (old !== undefined) {
    let nested = above.lastChild?.name === 'OrderedList' ? above.lastChild.lastChild : null
    while (nested && nested.name !== 'ListItem') nested = nested.prevSibling
    number(state, items, ((nested && numberOf(state, nested)) ?? 0) + 1, numbers)
    // The items after them close the gap.
    number(state, after(items[items.length - 1]), old, numbers)
  }
  dispatch(state.update({ ...move(state, items, shift, numbers), userEvent: 'input.indent' }))
  return true
}

// Shift-Tab moves the selected items out to the level of the item that holds
// them. The items after them in the nested list become their children.
export const outdentItems: StateCommand = ({ state, dispatch }) => {
  const items = selectedItems(state)
  if (!items) return false
  const first = items[0],
    parent = first.parent?.parent
  if (parent?.name !== 'ListItem') return false
  const shift = itemMarker(state, first).column - itemMarker(state, parent).column
  if (shift <= 0) return false
  const numbers: Numbers = new Map()
  if (numberOf(state, first) !== undefined) {
    const at = numberOf(state, parent)
    const next = (at ?? 0) + 1
    number(state, items, next, numbers)
    if (at !== undefined) number(state, after(parent), next + items.length, numbers)
    number(state, after(items[items.length - 1]), 1, numbers)
  }
  dispatch(state.update({ ...move(state, items, -shift, numbers), userEvent: 'delete.dedent' }))
  return true
}

/** Whether the selection is in a block with a syntax of its own, such as code. */
export function inOwnBlock(state: EditorState) {
  const { from, to } = state.selection.main
  const tree = treeTo(state, to)
  return ([-1, 1] as const).some((side) => {
    const block = enclosing(tree.resolveInner(from, side), isOwnBlock)
    return !!block && to <= block.to
  })
}

// Tab in Live Preview only indents code. In front of other text, the spaces would make it code.
export const keepText: StateCommand = ({ state }) => !!state.facet(formatting) && !inOwnBlock(state)
