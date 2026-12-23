import { EditorState, Transaction, type ChangeSpec, type TransactionSpec } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { drawnHeader } from './presentation'

// Live Preview draws the YAML header of a note as the property table. The header
// has to stay the first thing in the file, on lines of its own, and nobody can
// see the caret in it. So the caret and the text go to the first line below it.

// Edits that happen at the caret or the pointer. Others, such as a changed
// property or an edit by the assistant, know what they do in the header.
const placed = /^(?:input(?:$|\.(?:type|paste|drop|upload|format|complete)\b)|delete\b)/

const guard = EditorState.transactionFilter.of((tr): Transaction | TransactionSpec | TransactionSpec[] => {
  const state = tr.startState,
    { doc, lineBreak } = state,
    { main } = state.selection
  const end = state.facet(drawnHeader)
  const event = tr.annotation(Transaction.userEvent) ?? ''
  if (!end || !tr.docChanged || tr.annotation(Transaction.remote)) return tr
  const line = event === 'move.line'
  if (!line && !placed.test(event)) return tr
  // The first line of text, unless the note ends with its header.
  const start = Math.min(end + 1, doc.length)
  const changes: ChangeSpec[] = []
  let anchor = -1
  tr.changes.iterChanges((from, to, _a, _b, text) => {
    const next = text.length ? text.sliceString(0, 1) : doc.sliceString(to, to + 1)
    const whole = from === 0 && to >= end && !main.empty
    if (from > end || (from === end && next === '\n') || whole) changes.push({ from, to, insert: text })
    else {
      const insert = (text.length && start === end ? lineBreak : '') + text.toString()
      if (anchor < 0) anchor = start + insert.length
      if (insert || to > start) changes.push({ from: start, to: Math.max(start, to), insert })
    }
  })
  if (anchor < 0) return tr
  // The closing line of the header can't trade places with the text.
  if (line || !changes.length) return []
  return {
    changes,
    selection: { anchor },
    effects: tr.effects,
    userEvent: event,
    scrollIntoView: tr.scrollIntoView,
  }
})

// Where a caret in the header goes, or null if it can stay.
export function belowHeader(state: EditorState) {
  const end = state.facet(drawnHeader),
    { ranges, main } = state.selection
  return end && ranges.length === 1 && main.empty && main.head <= end && end < state.doc.length
    ? end + 1
    : null
}

export const headerEdges = [
  guard,
  EditorView.updateListener.of(({ view, state }) => {
    const anchor = belowHeader(state)
    if (anchor !== null) view.dispatch({ selection: { anchor } })
  }),
]
