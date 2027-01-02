import { syntaxTree } from '@codemirror/language'
import {
  ChangeSet,
  EditorSelection,
  EditorState,
  Transaction,
  type ChangeSpec,
  type Line,
  type SelectionRange,
} from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import type { SyntaxNode, Tree } from '@lezer/common'
import { leaveGap } from '../folding/folds'
import { leaveAlignmentGap } from '../marks/aligned'
import { goAfter, isAfter } from './afterBlock'
import { enclosing, isTextBlock } from '../../markdown/nodes'
import { formatting, inMessage } from '../text/presentation'
import { treeAfter } from '../text/syntax'
import { singleChange, type Filtered } from '../text/transactions'

// Live Preview draws some blocks in place of their Markdown: pictures,
// formulas, tables, rules and the fences around code. The caret stops beside
// them, but an ordinary key there edits characters nobody can see. These rules
// keep such a key from breaking the block, or from joining the text next to it.

// The code between two hidden fences. An empty block has no line for a caret.
export interface Fence {
  from: number
  to: number
  start: number
  end: number
  empty: boolean
}
export interface Hidden {
  from: number
  to: number
  part: 'block' | 'rule' | 'head' | 'tail'
  fence?: Fence
}

// Whether a line has nothing but the marks of a quote around it.
const blank = (line: Line) => !/[^\s>]/.test(line.text)
const depth = (line: Line) => /^[ \t>]*/.exec(line.text)![0].replace(/[^>]/g, '').length
// The marks on this line of the quote that the line above it is in, and what comes after them.
const marksBelow = (upper: Line, { text }: Line) =>
  new RegExp(`^(?:[ \\t]*>[ \\t]?){0,${depth(upper)}}`).exec(text)![0]
const inside = (upper: Line, lower: Line) => lower.text.slice(marksBelow(upper, lower).length)

// The hidden block that starts or ends exactly at pos.
export function hiddenAt(state: EditorState, pos: number, side: 'from' | 'to') {
  let found: Hidden | undefined
  state.facet(formatting)?.hidden.between(pos, pos, (from, to, { spec }) => {
    if (spec.part && (side === 'from' ? from : to) === pos) found = { from, to, ...spec }
  })
  return found
}

// The hidden fence on the line that holds pos.
export function fenceAt(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos)
  let found: (Hidden & { fence: Fence }) | undefined
  state.facet(formatting)?.hidden.between(line.from, line.to, (from, to, { spec }) => {
    if (spec.fence) found = { from, to, part: spec.part, fence: spec.fence }
  })
  return found
}

// Where the visible text of a line starts, after its hidden markers.
export function pastPrefix(state: EditorState, pos: number) {
  state.facet(formatting)?.hidden.between(pos, state.doc.lineAt(pos).to, (from, to, { spec }) => {
    if (from === pos && spec.guard === 'prefix') pos = to
  })
  return pos
}

// Whether a drawn block follows right below this code, with no line for a caret between them.
function touchesBlock(state: EditorState, fence: Fence) {
  const { to } = state.doc.lineAt(fence.to)
  return to < state.doc.length && !!hiddenAt(state, to + 1, 'from')
}

/**
 * Where the caret stops on its way out of code when another block touches it: after the
 * upper one of the two.
 */
export function betweenBlocks(state: EditorState, down: boolean) {
  const { doc, selection } = state
  const line = doc.lineAt(selection.main.head)
  if (down ? line.to === doc.length : !line.from) return null
  const hidden = fenceAt(state, down ? line.to + 1 : line.from - 1)
  if (hidden?.part !== (down ? 'tail' : 'head')) return null
  const { fence } = hidden
  if (down) return touchesBlock(state, fence) ? fence.to : null
  const above = fence.from - 1
  return above >= 0 && !fenceAt(state, above) && hiddenAt(state, above, 'to') ? above : null
}

const leaveHidden = (state: EditorState, pos: number, forward: boolean | null, old: number) =>
  leaveAlignmentGap(state, leaveGap(state, pos, forward, old), forward, old)

// A caret on a hidden fence can't be seen. Take it into the code, or out of the
// block in the direction it was moving. A click has no direction.
function leaveFence(state: EditorState, pos: number, forward: boolean | null) {
  const { doc } = state
  for (;;) {
    const hidden = fenceAt(state, pos)
    if (!hidden) return pos
    const { fence, part } = hidden
    const last = doc.lineAt(fence.to).number === doc.lines
    if (
      part === 'head'
        ? !fence.empty && forward !== false
        : !fence.empty && (forward === false || (forward === null && !last))
    )
      // The end of long code can be hidden, and a click stays out of that.
      return part === 'head'
        ? fence.start
        : forward === null
          ? leaveHidden(state, fence.end, null, pos)
          : fence.end
    if (forward === null) return pos
    if (forward) {
      if (last || touchesBlock(state, fence)) return fence.to
      const below = doc.lineAt(fence.to).to
      pos = leaveHidden(state, below + 1, true, below)
      // The code ends a collapsible block with nothing after it.
      if (pos <= below) return fence.end
    } else {
      const { number } = doc.lineAt(fence.from)
      if (number === 1) return fence.from
      pos = leaveHidden(state, doc.line(number - 1).to, false, fence.from)
    }
  }
}

// What a line starts with, behind the marks of the quotes around it.
const startOf = ({ from, text }: Line) => from + /^[ \t>]*/.exec(text)![0].length

const nodeAt = (state: EditorState, line: Line, side: 1 | -1) =>
  syntaxTree(state).resolveInner(side < 0 ? line.to : startOf(line), side)

// How the block on this line takes in text on the next one, as a table row, as
// more HTML, or as a lazy line of a list item or quote.
export function absorbs(state: EditorState, line: Line): 'table' | 'html' | 'lazy' | null {
  let text = false
  // A message shows a table and HTML as their Markdown, where the next line is meant to be a part.
  const drawn = !state.facet(inMessage)
  for (let node: SyntaxNode | null = nodeAt(state, line, -1); node; node = node.parent) {
    if (drawn && node.name === 'Table') return 'table'
    if (drawn && node.name === 'HTMLBlock')
      return /^\s*<(script|pre|style|textarea)\b[^]*<\/\1>/i.test(state.sliceDoc(node.from, node.to))
        ? null
        : 'html'
    if (node.name === 'Paragraph' || node.name === 'Task') text = true
    else if (text && (node.name === 'ListItem' || node.name === 'Blockquote')) return 'lazy'
  }
  return null
}

const underline = /^ {0,3}(?:-+|=+)[ \t]*$/
// Markers that only start a list after a blank line: empty ones, and numbers
// other than one.
export const weak = /^ {0,3}(?:(?:[-+*]|\d{1,9}[.)])[ \t]*$|(?!1[.)])\d{1,9}[.)][ \t])/
// Lines that end a paragraph or a table on their own.
export const interrupts = /^ {0,3}(?:>|#{1,6}(?:[ \t]|$)|[-+*][ \t]+\S|1[.)][ \t]+\S|`{3}|~{3}|\$\$)/

// Whether text directly above this line changes what it is: a rule becomes a
// heading underline, and indented code or a numbered list turns into text.
// `own` is the line without the marks of a quote that the text is in, too.
function fragile(state: EditorState, line: Line, own: string) {
  if (underline.test(own)) return true
  for (let node: SyntaxNode | null = nodeAt(state, line, 1); node; node = node.parent) {
    if (/^(?:CodeBlock|LinkReference|SetextHeading\d)$/.test(node.name)) return true
    // Also a later item, which comes first when those above it go.
    if (node.name === 'ListItem' && node.from >= line.from && node.parent?.name === 'OrderedList')
      return weak.test(own)
  }
  return false
}

// A line of an ordinary paragraph, outside lists.
function prose(state: EditorState, line: Line) {
  let node: SyntaxNode | null = nodeAt(state, line, -1)
  while (node && node.name !== 'Paragraph') node = node.parent
  for (node = node?.parent ?? null; node?.name === 'Blockquote';) node = node.parent
  return node?.name === 'Document'
}

// What tells whether a line is an item, and whether that has any text.
const opening = ({ text }: Line) => /^[ \t>]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?\S?/.exec(text)![0].trimEnd()

// Whether a line starts an item or is a rule, or makes a heading of the one above.
const isMark = (state: EditorState, line: Line) =>
  /^(?:ListMark|HorizontalRule)$/.test(nodeAt(state, line, 1).name)
const isUnderline = (state: EditorState, line: Line) =>
  underline.test(line.text.replace(/^[ \t>]*/, '')) && nodeAt(state, line, 1).name === 'HeaderMark'
// Whether the same characters are only text, or make a heading of the line above.
const isText = (tree: Tree | null, line: Line) =>
  !!tree && !!enclosing(tree.resolveInner(startOf(line), 1), isTextBlock)

// Whether these two lines need a blank line between them to stay as they are.
function needsGap(state: EditorState, upper: Line, lower: Line) {
  const joined = absorbs(state, upper)
  if (joined === 'html') return true
  if (joined === 'table') return !interrupts.test(inside(upper, lower))
  return depth(upper) === depth(lower) && prose(state, upper) && fragile(state, lower, inside(upper, lower))
}

function guardDelete(tr: Transaction): Filtered {
  const state = tr.startState,
    { doc } = state,
    { head } = state.selection.main
  const event = tr.annotation(Transaction.userEvent)
  const backward = event === 'delete.backward'
  const change = singleChange(tr)
  if (!change || change.insert || (backward ? change.to : change.from) !== head) return tr
  const { from, to } = change
  const go = (target: number): Filtered => {
    const pos = leaveHidden(state, target, !backward, head)
    return pos === head ? [] : { selection: { anchor: pos }, userEvent: 'select', scrollIntoView: true }
  }
  const remove = (a: number, b: number, anchor: number): Filtered => ({
    changes: { from: a, to: b },
    selection: { anchor },
    userEvent: event,
    scrollIntoView: true,
  })
  const own = hiddenAt(state, head, backward ? 'to' : 'from')
  if (own?.fence) {
    const { fence } = own
    if (fence.empty) return remove(fence.from, fence.to, fence.from)
    return go(backward ? fence.end : fence.start)
  }
  // At the edge of a hidden block, the key deletes that block.
  if (own) return tr
  // From after a callout, the caret goes back into it first.
  if (backward && isAfter(state, head)) return { selection: { anchor: head }, userEvent: 'select' }
  const upper = doc.lineAt(from),
    lower = doc.lineAt(to)
  if (from !== upper.to || to !== lower.from || lower.number !== upper.number + 1) return tr
  const above = fenceAt(state, upper.to) ?? hiddenAt(state, upper.to, 'to')
  const below = fenceAt(state, lower.from) ?? hiddenAt(state, lower.from, 'from')
  // The first or last line of the code itself.
  if (above?.part === 'head' || below?.part === 'tail') {
    const { fence } = (above?.part === 'head' ? above : below)!
    if (!doc.sliceString(fence!.start, fence!.end).trim())
      return backward ? remove(fence!.from, fence!.to, fence!.from) : []
    return backward && !lower.text.trim() ? remove(lower.from, lower.to + 1, lower.from) : []
  }
  const end = (line: Line, hidden = hiddenAt(state, line.to, 'to')) => hidden?.fence?.end ?? line.to
  const start = (line: Line, hidden = fenceAt(state, line.from)) =>
    hidden?.fence.start ?? pastPrefix(state, line.from)
  // Joining the next line leaves its hidden quote, heading or list marker behind.
  const text = pastPrefix(state, lower.from)
  const join = () => (text === lower.from ? tr : remove(from, text, from))
  if (!blank(upper) && !blank(lower)) {
    if (!above && !below) return join()
    if (backward && above?.fence?.empty) return remove(above.fence.from, above.fence.to, above.fence.from)
    return go(backward ? end(upper) : start(lower))
  }
  if (blank(upper) && blank(lower)) return join()
  // Removing the only blank line between two blocks makes them neighbors.
  const a = !blank(upper) ? upper : upper.number > 1 ? doc.line(upper.number - 1) : null
  const b = !blank(lower) ? lower : lower.number < doc.lines ? doc.line(lower.number + 1) : null
  if (a && b && !blank(a) && !blank(b) && needsGap(state, a, b)) return go(backward ? end(a) : start(b))
  if (above?.fence && !above.fence.empty) return remove(from, text, above.fence.end)
  if (blank(lower)) return join()
  const gone = upper.from - to
  if (below?.fence && !below.fence.empty) return remove(upper.from, to, below.fence.start + gone)
  // Spaces left on an empty line would indent the block below it, and a mark of the same quote
  // would be there twice.
  const quoted = text > lower.from && depth(upper) === depth(lower)
  if (upper.length && (depth(upper) ? quoted : below)) return remove(upper.from, to, text + gone)
  return tr
}

// Replacing a selection that covers a hidden block only in part, or just the line
// break beside it, would join text to the block or cut off one of its fences.
// The rest of the selection goes, and the block keeps its own lines.
function guardReplace(tr: Transaction): Filtered {
  const state = tr.startState,
    { doc } = state,
    { from, to } = state.selection.main
  const change = singleChange(tr)
  if (!change || change.from !== from || change.to !== to) return tr
  const text = change.insert
  // The lines of these hidden parts, with the breaks and the gap around them.
  const kept: { from: number; to: number }[] = []
  let at = from
  // Selected blank lines may go where Markdown doesn't need them.
  const empty = !text && !/\S/.test(doc.sliceString(from, to))
  const gap = (number: number) =>
    number > 0 &&
    number + 2 <= doc.lines &&
    blank(doc.line(number + 1)) &&
    (!empty || needsGap(state, doc.line(number), doc.line(number + 2)))
  const keep = (first: number, last: number, start?: number, end?: number) => {
    const upper = doc.lineAt(first),
      lower = doc.lineAt(last)
    // Whole lines above can go without a trace.
    if (!text && to === upper.from && from === doc.lineAt(from).from) return
    const a = end ?? upper.from - (gap(upper.number - 2) ? 2 : 1)
    const b = start ?? lower.to + (gap(lower.number) ? 2 : 1)
    if (a >= to || b <= from) return
    kept.push({ from: Math.max(a, from), to: Math.min(b, to) })
    // From the blank line below a block, the text goes to what is left after it.
    if (from > a && from < b) at = from > lower.to ? b : (start ?? end ?? from)
  }
  state
    .facet(formatting)!
    .hidden.between(Math.max(0, from - 1), Math.min(doc.length, to + 1), (a, b, { spec }) => {
      const { part, fence } = spec as Hidden
      if (!part || (from <= (fence ?? { from: a }).from && to >= (fence ?? { to: b }).to)) return
      if (!fence || fence.empty) keep((fence ?? { from: a }).from, (fence ?? { to: b }).to)
      else if (part === 'head') keep(fence.from, fence.from, fence.start)
      else keep(fence.to, fence.to, undefined, fence.end)
    })
  if (!kept.length) return tr
  kept.sort((a, b) => a.from - b.from)
  const changes: { from: number; to: number; insert?: string }[] = text
    ? [{ from: at, to: at, insert: text }]
    : []
  let pos = from
  for (const part of [...kept, { from: to, to }]) {
    if (part.from > pos) changes.push({ from: pos, to: part.from })
    pos = Math.max(pos, part.to)
  }
  const set = ChangeSet.of(changes, doc.length)
  return {
    changes: set,
    selection: { anchor: set.mapPos(at, 1) },
    userEvent: tr.annotation(Transaction.userEvent),
    scrollIntoView: true,
  }
}

// Whether this holds nothing but hidden marks, such as those of a heading or of bold text. What
// has something drawn in its place can be seen.
function isUnseen(state: EditorState, from: number, to: number) {
  state.facet(formatting)?.hidden.between(from, to, (a, b, { spec }) => {
    if (a <= from && b > from && !spec.widget && !spec.part) from = b
  })
  return from >= to
}

/**
 * The part of a selection that shows on the page, or null for all of it. Clicking three times on a
 * line also selects its break, and a drag into the margin or Shift+Home the hidden marker in front
 * of its text. Text typed over those would join the next block, or lose its own marker. A selection
 * of nothing but hidden marks is only a caret. Several lines keep the marker of the first one.
 */
function seenPart(state: EditorState, { anchor, head, from, to }: SelectionRange, pointer: boolean) {
  const { doc } = state
  const end = pointer && to === doc.lineAt(to).from ? to - 1 : to
  const single = doc.lineAt(from).to >= end
  // A key moves only the head. Other commands, such as Select all, mean the marker too.
  const start = single && (pointer || head < anchor) ? Math.min(pastPrefix(state, from), end) : from
  if (isUnseen(state, start, end)) return EditorSelection.cursor(Math.min(Math.max(anchor, start), end))
  if (start === from && end === to) return null
  return anchor < head ? EditorSelection.range(start, end) : EditorSelection.range(end, start)
}

// Keep the caret out of hidden fences, and keep Backspace and Delete from
// joining text to a block. The caret moves to that block instead, where the
// next press deletes it as a whole.
const guard = EditorState.transactionFilter.of((tr): Filtered => {
  const state = tr.startState
  if (!state.facet(formatting) || state.selection.ranges.length !== 1 || tr.annotation(Transaction.remote))
    return tr
  if (tr.docChanged) {
    if (!state.selection.main.empty)
      return replaced.test(tr.annotation(Transaction.userEvent) ?? '') ? guardReplace(tr) : tr
    return tr.isUserEvent('delete.backward') || tr.isUserEvent('delete.forward') ? guardDelete(tr) : tr
  }
  if (tr.selection?.ranges.length !== 1 || !tr.isUserEvent('select')) return tr
  if (tr.effects.some((effect) => effect.is(goAfter))) return tr
  const { head, goalColumn, empty } = tr.selection.main
  const pointer = tr.isUserEvent('select.pointer')
  let selection: SelectionRange | null = null
  if (empty) {
    const old = state.selection.main.head
    const back = !pointer && head === old - 1 && isAfter(state, old) && !hiddenAt(state, old, 'to')
    const pos = back ? old : leaveFence(state, head, pointer ? null : head >= old)
    if (pos !== head) selection = EditorSelection.cursor(pos, 0, undefined, goalColumn)
  } else if (!tr.isUserEvent('select.search')) selection = seenPart(state, tr.selection.main, pointer)
  if (!selection) return tr
  return {
    selection,
    userEvent: tr.annotation(Transaction.userEvent),
    effects: tr.effects,
    scrollIntoView: tr.scrollIntoView,
  }
})

// What is selected in Source can be hidden in Live Preview.
const seenAfterSource = EditorView.updateListener.of(({ view, state, startState }) => {
  const { main, ranges } = state.selection
  if (main.empty || ranges.length !== 1 || !state.facet(formatting) || startState.facet(formatting)) return
  if (isUnseen(state, main.from, main.to)) view.dispatch({ selection: { anchor: main.to } })
})

export const blockEdges = [guard, seenAfterSource]

const replaced = /^(?:input(?:\.type|\.paste)?|delete\.(?:selection|cut|backward|forward))$/
const written = /^input(?:\.(?:type|paste|drop|upload|format|complete))?$/

// The changes of an edit with letters in place of what is typed, which is text even where it
// looks like a marker.
function asText({ changes, startState }: Transaction) {
  const typed: ChangeSpec[] = []
  changes.iterChanges((from, to, _a, _b, text) =>
    typed.push({ from, to, insert: text.toString().replace(/\S/g, 'x') }),
  )
  return startState.changes(typed)
}

// Text added next to a block on its own line gets a blank line where Markdown
// would otherwise merge the two.
export const separateBlocks = EditorState.transactionFilter.of((tr): Filtered => {
  const state = tr.startState,
    { doc } = state
  const event = tr.annotation(Transaction.userEvent) ?? ''
  if (!tr.docChanged || !state.facet(formatting) || tr.annotation(Transaction.remote)) return tr
  // Typed markers stay literal text, so only another edit can add real ones.
  const typed = event === 'input.type'
  const changes = typed ? asText(tr) : tr.changes
  const next = changes.apply(doc)
  const after = (line: Line) => treeAfter(state, syntaxTree(state), changes, line.to)
  const breaks = new Set<number>()
  const interrupting = (text: string) => !typed && interrupts.test(text)
  const deletes = tr.isUserEvent('delete')
  // Line breaks that are deleted one by one are left to guardDelete.
  const key = deletes && state.selection.main.empty && /^delete\.(?:back|for)ward$/.test(event)
  if (key ? next.lines === doc.lines : deletes || written.test(event)) {
    const back = tr.changes.invertedDesc
    // The line this one was before the edit, unless it is new or was empty.
    const before = (line: Line, side: 'from' | 'to') => {
      const pos = back.mapPos(line[side], side === 'from' ? 1 : -1)
      const old = doc.lineAt(pos)
      return old[side] === pos && !blank(old) ? old : null
    }
    // Whether an item or a rule can have become text: the item lost its own text, or the line
    // above is another one now. A mark that isn't typed is meant as one.
    const isLost = (a: Line | null, b: Line | null, upper: Line, lower: Line) => {
      if (!a && !b) return false
      // It may have lost only the marks of a quote around the heading.
      if (isUnderline(state, doc.lineAt(back.mapPos(lower.from, 1)))) return false
      const same = !!b && opening(b) === opening(lower)
      // Most keys only write in a line. This is quicker than parsing.
      const below = same && a?.number === b.number - 1 && next.lines === doc.lines
      if (below && opening(a) === opening(upper)) return false
      return (b && isMark(state, b)) || (!typed && !deletes && !same)
    }
    // The last line of a list that gets a blank line above it.
    let listed = 0
    tr.changes.iterChangedRanges((_a, _b, from, to) => {
      const last = Math.min(next.lines, next.lineAt(to).number + 1)
      for (let n = Math.max(2, next.lineAt(from).number); n <= last; n++) {
        const upper = next.line(n - 1),
          lower = next.line(n)
        if (blank(upper) || blank(lower)) continue
        const a = before(upper, 'to'),
          b = before(lower, 'from')
        const own = inside(upper, lower)
        const neighbors = !!a && b?.number === a.number + 1
        if (weak.test(own.trimStart()) || underline.test(own)) {
          if (n <= listed + 1) listed = n
          else if (isLost(a, b, upper, lower) && isText(after(lower), lower)) {
            breaks.add(lower.from)
            listed = n
          }
        }
        // Both were neighbors already, or both are part of the new text.
        if (key || neighbors || (!a && !b)) continue
        let gap = false
        if (a) {
          const joined = absorbs(state, a)
          const row = !typed && /^[ \t]*\|/.test(own)
          if (joined === 'html') gap = true
          else if (joined === 'table') gap = !row && !interrupting(own)
          else if (joined === 'lazy')
            gap =
              !b &&
              !doc.lineAt(back.mapPos(lower.from, 1)).length &&
              !/^(?:[ \t]|!\[|[-+*][ \t]|\d{1,9}[.)][ \t])/.test(lower.text) &&
              !interrupting(lower.text)
        }
        const above = a
          ? depth(a) === depth(lower) && prose(state, a)
          : typed || (!interrupts.test(upper.text) && !weak.test(upper.text))
        if (!gap && above) gap = !!b && fragile(state, b, own)
        if (gap) breaks.add(lower.from)
      }
    })
  }
  // Without its first item, the rest of a numbered list needs a blank line
  // above it to stay a list.
  if (deletes || written.test(event))
    tr.changes.iterChangedRanges((from, to, at) => {
      const line = doc.lineAt(to)
      let item: SyntaxNode | null = nodeAt(state, line, 1)
      while (item && item.name !== 'ListItem') item = item.parent
      let sibling = item?.nextSibling
      while (sibling?.name === 'QuoteMark') sibling = sibling.nextSibling
      const list = item?.parent
      if (!item || list?.name !== 'OrderedList' || sibling?.name !== 'ListItem') return
      if (item.prevSibling && from > list.from) return
      if (doc.lineAt(item.from).number !== line.number) return
      const first = next.lineAt(at),
        rest = next.lineAt(tr.changes.mapPos(doc.lineAt(sibling.from).from, 1))
      const number = /^[ \t>]*\d{1,9}[.)](?:[ \t]|$)/
      if (rest.number <= first.number || number.test(first.text) || !number.test(rest.text)) return
      const above = next.line(rest.number - 1)
      if (blank(above) || /^[ \t>]*#/.test(above.text)) return
      // Below another list, only some programs take it for an item.
      const now = after(rest)?.resolveInner(startOf(rest), 1) ?? null
      if (!enclosing(now, (name) => name === 'ListItem')?.prevSibling) breaks.add(rest.from)
    })
  if (!breaks.size) return tr
  const gaps = ChangeSet.of(
    [...breaks]
      .sort((a, b) => a - b)
      .map((from) => {
        const lower = next.lineAt(from)
        const marks = marksBelow(next.line(lower.number - 1), lower)
        return { from, insert: marks.trimEnd() + state.lineBreak }
      }),
    next.length,
    state.lineBreak,
  )
  return [tr, { changes: gaps, selection: tr.newSelection.map(gaps, 1), sequential: true }]
})
