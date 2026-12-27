import { insertNewlineContinueMarkupCommand } from '@codemirror/lang-markdown'
import type { StateCommand } from '@codemirror/state'
import { enterCallout } from '../marks/calloutEdits'
import { innerItem } from '../text/lists'
import { parsedTo, treeTo } from '../text/syntax'

const continueList = insertNewlineContinueMarkupCommand({ nonTightLists: false })

// Enter at the end of a list item's last line, such as an image under its
// text, starts the next item at the same level instead of a continuation.
function nextItem(target: Parameters<StateCommand>[0]) {
  const { state, dispatch } = target,
    { head } = state.selection.main
  const line = state.doc.lineAt(head)
  if (head !== line.to || !/\S/.test(line.text)) return false
  const item = innerItem(treeTo(state, state.doc.length).resolveInner(head, -1))
  if (!item || item.from >= line.from || item.to > line.to) return false
  const first = state.doc.lineAt(item.from)
  const marker = /^([ \t]*)(?:([-+*])|(\d{1,9})([.)]))([ \t]+)(\[[ xX]\][ \t]+)?/.exec(
    first.text.slice(item.from - first.from),
  )
  if (!marker || !/^[ \t]*$/.test(first.text.slice(0, item.from - first.from))) return false
  const indent = first.text.slice(0, item.from - first.from) + marker[1]
  const number = marker[3] ? Number(marker[3]) + 1 : 0
  const insert =
    state.lineBreak +
    indent +
    (marker[2] ?? `${number}${marker[4]}`) +
    (marker[5].length > 4 ? ' ' : marker[5]) +
    (marker[6] ? '[ ] ' : '')
  const changes: { from: number; to?: number; insert: string }[] = [{ from: head, insert }]
  // Renumber the following items as long as they count up, unlike in a list like "1. 1. 1.".
  if (number)
    for (
      let next = item.nextSibling, n = number + 1;
      next?.name === 'ListItem';
      next = next.nextSibling, n++
    ) {
      const at = /^[ \t]*\d{1,9}/.exec(state.sliceDoc(next.from, next.from + 16))
      const digits = at && /\d+/.exec(at[0])!
      if (!digits || Number(digits[0]) !== n - 1) break
      changes.push({ from: next.from + digits.index, to: next.from + at[0].length, insert: String(n) })
    }
  dispatch(
    state.update({
      changes,
      selection: { anchor: head + insert.length },
      scrollIntoView: true,
      userEvent: 'input',
    }),
  )
  return true
}

// Enter on an empty line of a quote ends the quote there, as it ends a list
// on an empty item. In a nested quote it leaves the inner one.
function leaveQuote({ state, dispatch }: Parameters<StateCommand>[0]) {
  const { head } = state.selection.main
  const line = state.doc.lineAt(head)
  if (head !== line.to || !/^[ \t]*(?:>[ \t]*)+$/.test(line.text)) return false
  const mark = line.from + line.text.lastIndexOf('>')
  let node = treeTo(state, line.to).resolveInner(mark, 1),
    listed = false
  if (node.name !== 'QuoteMark') return false
  for (; node.parent; node = node.parent) listed ||= node.name === 'ListItem'
  // Outside a list, the spaces before the mark would indent the next line.
  const from = !listed && !/\S/.test(state.sliceDoc(line.from, mark)) ? line.from : mark
  dispatch(
    state.update({
      changes: { from, to: line.to },
      selection: { anchor: from },
      scrollIntoView: true,
      userEvent: 'delete',
    }),
  )
  return true
}

// Standard Markdown lists, including nested and numbered lists, use the
// Markdown command. Also continue shorthand without rewriting it on disk.
export const continueMarkdown: StateCommand = (given) => {
  if (enterCallout(given)) return true
  if (!given.state.selection.main.empty) return false
  const target = parsedTo(given, given.state.doc.length)
  const { state, dispatch } = target,
    { head } = state.selection.main
  const line = state.doc.lineAt(head)
  if (leaveQuote(target) || nextItem(target)) return true
  const match = /^([ \t]*)([-+*][ \t]+)?(\[[ xX]?\])([ \t]*)(?=\S|$)/.exec(line.text)
  if (!match || head < line.from + match[0].length) return continueList(target)
  const marker = line.from + match[1].length + (match[2]?.length ?? 0)
  if (treeTo(state, line.to).resolve(marker + 1).name !== 'TaskShorthand') return continueList(target)
  const prefix = match[0].replace(/[xX]/, ' ')
  const exit = line.text.length === prefix.length
  const from = exit ? line.from : head
  const insert = exit ? '' : '\n' + prefix
  dispatch(
    state.update({
      changes: { from, to: head, insert },
      selection: { anchor: from + insert.length },
      scrollIntoView: true,
      userEvent: 'input',
    }),
  )
  return true
}
