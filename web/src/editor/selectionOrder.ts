import { Transaction } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

// An edit of the assistant, of another device or of undo can replace all text
// around a selection. CodeMirror then moves its two ends past each other, and the
// next key throws an error. This leaves a caret after the new text instead.
export const selectionOrder = EditorView.updateListener.of(({ view }) => {
  const { from, to } = view.state.selection.main
  if (from > to)
    view.dispatch({ selection: { anchor: from }, annotations: Transaction.addToHistory.of(false) })
})
