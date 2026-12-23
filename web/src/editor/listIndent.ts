import type { EditorState, StateCommand } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { treeTo } from './syntax'

// A list marker with the spaces after it. Numbered markers capture the number.
const marker = /^(?:[-+*]|(\d{1,9})[.)])([ \t]*)/
const raw = /^(?:FencedCode|CodeBlock|Table|HTMLBlock|FrameBlock|FrameCode|DisplayMath)$/

const same = (a: SyntaxNode, b: SyntaxNode) => a.from === b.from && a.to === b.to && a.name === b.name

// The item before or after this one. A quoted list has quote marks in between.
function sibling(node: SyntaxNode, dir: 1 | -1) {
  let next = dir > 0 ? node.nextSibling : node.prevSibling
  while (next?.name === 'QuoteMark') next = dir > 0 ? next.nextSibling : next.prevSibling
  return next?.name === 'ListItem' ? next : null
}

function outer(node: SyntaxNode) {
  for (let up = node.parent; up; up = up.parent) if (up.name === 'ListItem') return up
  return null
}

// The list item that owns the line of pos, unless that line is code or a table.
function itemAt(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos)
  const at = line.from + /^(?:[ \t]*>?)*/.exec(line.text)![0].length
  for (
    let node: SyntaxNode | null = treeTo(state, state.doc.length).resolveInner(at, 1);
    node;
    node = node.parent
  ) {
    if (raw.test(node.name)) return null
    if (node.name === 'ListItem') return node
  }
  return null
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

function move(state: EditorState, items: SyntaxNode[], shift: number, numbers: Map<number, number>) {
  const { doc } = state
  const quoted = (() => {
    for (let up = items[0].parent; up; up = up.parent) if (up.name === 'Blockquote') return true
    return false
  })()
  const changes: { from: number; to: number; insert: string }[] = []
  // New numbers, with the shift of the same line where the two meet.
  const renumbered = new Map<number, { to: number; insert: string }>()
  for (const [at, n] of numbers) {
    const digits = /^\d+/.exec(state.sliceDoc(at, at + 9))
    if (digits) renumbered.set(at, { to: at + digits[0].length, insert: String(n) })
  }
  const last = doc.lineAt(items[items.length - 1].to).number
  for (let n = doc.lineAt(items[0].from).number; n <= last; n++) {
    const line = doc.line(n)
    if (!/\S/.test(line.text)) continue
    const from = line.from + (quoted ? /^(?:[ \t]{0,3}>[ \t]?)*/.exec(line.text)![0].length : 0)
    if (shift > 0) {
      const number = renumbered.get(from)
      renumbered.delete(from)
      changes.push({ from, to: number?.to ?? from, insert: ' '.repeat(shift) + (number?.insert ?? '') })
    } else {
      const space = /^[ \t]*/.exec(doc.sliceString(from, line.to))![0].length
      if (space) changes.push({ from, to: from + Math.min(space, -shift), insert: '' })
    }
  }
  for (const [from, { to, insert }] of renumbered) changes.push({ from, to, insert })
  const set = state.changes(changes)
  return { changes: set, selection: state.selection.map(set, 1), scrollIntoView: true }
}

// The number of a numbered item.
function numberOf(state: EditorState, item: SyntaxNode) {
  const digits = marker.exec(state.sliceDoc(item.from, item.from + 12))?.[1]
  return digits === undefined ? undefined : Number(digits)
}

// Numbers the items from start. Stops at the first one that has no number.
function number(state: EditorState, item: SyntaxNode | null, start: number, numbers: Map<number, number>) {
  for (; item && numberOf(state, item) !== undefined; item = sibling(item, 1)) numbers.set(item.from, start++)
}

const column = (state: EditorState, item: SyntaxNode) => item.from - state.doc.lineAt(item.from).from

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
  const mark = marker.exec(state.sliceDoc(above.from, above.from + 16))
  if (!mark) return false
  const gap = mark[2].length
  const shift =
    column(state, above) + mark[0].length - gap + (gap > 0 && gap <= 4 ? gap : 1) - column(state, first)
  if (shift <= 0) return true
  const numbers = new Map<number, number>()
  const old = numberOf(state, first)
  if (old !== undefined) {
    let nested = above.lastChild?.name === 'OrderedList' ? above.lastChild.lastChild : null
    while (nested && nested.name !== 'ListItem') nested = nested.prevSibling
    let n = ((nested && numberOf(state, nested)) ?? 0) + 1
    for (const item of items) numbers.set(item.from, n++)
    // The items after them close the gap.
    number(state, sibling(items[items.length - 1], 1), old, numbers)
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
  const shift = column(state, first) - column(state, parent)
  if (shift <= 0) return false
  const numbers = new Map<number, number>()
  if (numberOf(state, first) !== undefined) {
    const at = numberOf(state, parent)
    let n = (at ?? 0) + 1
    for (const item of items) numbers.set(item.from, n++)
    if (at !== undefined) number(state, sibling(parent, 1), n, numbers)
    number(state, sibling(items[items.length - 1], 1), 1, numbers)
  }
  dispatch(state.update({ ...move(state, items, -shift, numbers), userEvent: 'delete.dedent' }))
  return true
}
