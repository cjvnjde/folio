import {
  EditorState,
  Transaction,
  type ChangeSet,
  type StateCommand,
  type Text,
  type TransactionSpec,
} from '@codemirror/state'
import { calloutAt, calloutTitleAt, type Callout } from './callouts'
import { pastPrefix } from '../typing/edges'
import { outside } from '../typing/format'
import { formatting } from '../text/presentation'
import { treeTo } from '../text/syntax'
import { singleChange, type Filtered } from '../text/transactions'

// Live Preview hides the "[!NOTE]" of a callout and shows an icon with the title.
// The title is one line, and the text starts below it. A callout without a title of
// its own keeps a bare marker, which other apps need to know it as one.

// What the lines below the title start with to belong to the callout.
function linePrefix({ doc }: EditorState, { from, mark }: Callout) {
  const before = doc.sliceString(doc.lineAt(from).from, mark.from)
  return before.trimEnd().replace(/[^>\t]/g, ' ') + ' '
}

// The change that keeps one space between the marker and a title, and none without a
// title.
function spaceTitle(doc: Text, mark: number): TransactionSpec | null {
  const { text, from, to } = doc.lineAt(mark)
  const title = text.slice(mark - from)
  if (!title.trim()) return title ? { changes: { from: mark, to } } : null
  return /^[ \t]/.test(title) ? null : { changes: { from: mark, insert: ' ' } }
}

/** The same for a title from an input method, which writes without passing the rules. */
export function spaceComposed(state: EditorState): TransactionSpec | null {
  const callout = state.facet(formatting) && calloutTitleAt(state, state.selection.main.head)
  const spec = callout && spaceTitle(state.doc, callout.mark.to)
  // Undo takes it back together with the word.
  return spec && { ...spec, userEvent: 'input.type.compose' }
}

// Goes on in the text, and takes along what follows the caret. At the start of a title
// it adds a line above the callout.
function leaveTitle(state: EditorState, callout: Callout): TransactionSpec {
  const { doc } = state,
    { main } = state.selection
  const { from, to, mark, title } = callout
  // The hidden end of a bold title stays with it.
  const past = main.empty ? outside(state.facet(formatting)!.hidden, main.head, true) : main.from
  const start = Math.max(past, title.from),
    end = Math.max(main.to, start)
  const line = doc.lineAt(from)
  if (end === title.from && title.from < title.to && line.from === from)
    return {
      changes: { from, insert: state.lineBreak },
      selection: { anchor: title.from + 1 },
      userEvent: 'input.line',
      scrollIntoView: true,
    }
  const rest = doc.sliceString(end, title.to).trim()
  const kept = doc.sliceString(title.from, start).trimEnd()
  const cut = { from: kept ? title.from + kept.length : mark.to, to: title.to }
  if (to > title.to && !rest) {
    const next = doc.line(line.number + 1)
    const text = pastPrefix(state, next.from + /^[ \t>]*/.exec(next.text)![0].length)
    const space = /^[ \t]*/.exec(doc.sliceString(text, next.to))![0].length
    const changes = state.changes(cut)
    return {
      changes,
      selection: { anchor: changes.mapPos(text + space, 1) },
      userEvent: changes.empty ? 'select' : 'input.line',
      scrollIntoView: true,
    }
  }
  const above = state.lineBreak + linePrefix(state, callout)
  return {
    changes: { ...cut, insert: above + rest },
    selection: { anchor: cut.from + above.length },
    userEvent: 'input.line',
    scrollIntoView: true,
  }
}

/** Enter in the title of a callout. */
export const enterCallout: StateCommand = ({ state, dispatch }) => {
  const { main, ranges } = state.selection
  if (!state.facet(formatting) || ranges.length > 1) return false
  const callout = calloutTitleAt(state, main.from)
  if (!callout || main.to > callout.title.to) return false
  dispatch(state.update(leaveTitle(state, callout)))
  return true
}

// Takes the frame away and keeps the text in it.
function unwrap(state: EditorState, { from, to, title }: Callout): TransactionSpec {
  const { doc } = state
  // How many quotes it is in, counting itself.
  let depth = 0
  for (let node = treeTo(state, to).resolve(from, 1).parent; node; node = node.parent)
    if (node.name === 'Blockquote') depth++
  const head = { from, to: title.from }
  const changes = [head]
  const { number } = doc.lineAt(from)
  for (let n = number + 1; n <= doc.lineAt(to).number; n++) {
    const line = doc.line(n)
    const marks = [.../^[ \t>]*/.exec(line.text)![0].matchAll(/>[ \t]?/g)]
    const own = marks[depth - 1]
    const start = line.from + (own?.index ?? 0),
      end = start + (own?.[0].length ?? 0)
    // Nothing is left on the line of a callout without a title.
    if (n === number + 1 && title.from === title.to) head.to = end
    else if (own) changes.push({ from: start, to: end })
  }
  return {
    changes,
    selection: { anchor: from },
    // Not a plain Backspace: that would only take the hidden marker before it.
    userEvent: 'delete.block',
    scrollIntoView: true,
  }
}

// Backspace at the start of the text goes to the title, and takes an empty line along.
function backToTitle(state: EditorState): TransactionSpec | null {
  const { doc } = state,
    { head } = state.selection.main
  const line = doc.lineAt(head)
  if (line.number === 1 || !/^[ \t]*>[ \t>]*$/.test(line.text.slice(0, head - line.from))) return null
  const callout = calloutAt(state, head)
  if (!callout || doc.lineAt(callout.from).number !== line.number - 1) return null
  const anchor = callout.title.to
  return head < line.to
    ? { selection: { anchor }, userEvent: 'select', scrollIntoView: true }
    : {
        changes: { from: anchor, to: line.to },
        selection: { anchor },
        userEvent: 'delete.block',
        scrollIntoView: true,
      }
}

export const calloutTitles = EditorState.transactionFilter.of((tr): Filtered => {
  const state = tr.startState,
    { main, ranges } = state.selection
  const event = tr.annotation(Transaction.userEvent) ?? ''
  if (!tr.docChanged || !state.facet(formatting) || tr.annotation(Transaction.remote)) return tr
  if (ranges.length > 1 || !/^(?:input|delete)(?:\.(?!ai|line|block)|$)/.test(event)) return tr
  const change = singleChange(tr)
  const back = main.empty && /^delete(?:\.backward)?$/.test(event) && change?.to === main.head
  const callout = calloutTitleAt(state, main.from)
  if (!callout) return (back && backToTitle(state)) || tr
  const { mark, title } = callout
  // The caret rests in the title, but the change is elsewhere: a property, for example.
  if (!tr.changes.touchesRange(state.doc.lineAt(mark.from).from, title.to)) return tr

  // The edit itself, and what it means for the space before the title.
  const spaced = (edit: Transaction | (TransactionSpec & { changes: ChangeSet })): Filtered => {
    const spec = spaceTitle(edit.changes.apply(state.doc), edit.changes.mapPos(mark.to, -1))
    return spec ? [edit, { ...spec, sequential: true }] : edit
  }
  const replace = (from: number, to: number, insert: string) =>
    spaced({
      changes: state.changes({ from, to, insert }),
      selection: { anchor: from + insert.length },
      userEvent: event,
      scrollIntoView: tr.scrollIntoView,
    })

  if (change && main.empty && /^delete\.(?:back|for)ward$/.test(event)) {
    if (back && main.head <= title.from) return unwrap(state, callout)
    const from = Math.max(change.from, title.from),
      to = Math.min(change.to, title.to)
    if (from >= to) return []
    if (from > change.from || to < change.to) return replace(from, to, '')
  }
  if (change && change.from >= mark.to && change.to <= title.to && change.insert.includes('\n')) {
    if (event === 'input' && /^\n[ \t]*$/.test(change.insert)) return leaveTitle(state, callout)
    if (/^input\.(?:type|paste|drop)$/.test(event))
      return replace(change.from, change.to, change.insert.trim().replace(/\s*\n\s*/g, ' '))
  }
  // The marker itself can go, with a selection that starts above it.
  return tr.changes.touchesRange(mark.to - 1, mark.to) === 'cover' ? tr : spaced(tr)
})
