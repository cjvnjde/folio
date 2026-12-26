import type { EditorState, Line, StateCommand } from '@codemirror/state'
import { formatting } from '../text/presentation'

// Live Preview hides the Markdown in front of a list item, or draws a bullet, a
// number or a checkbox in its place. The caret can stand in front of that mark.
// There the keys act on the lines and leave the mark alone, while text that is
// typed there still goes behind it.

/** Where the mark of the list item on this line starts, if it has one that is drawn. */
export function markStart(state: EditorState, line: Line) {
  let start: number | undefined
  state.facet(formatting)?.hidden.between(line.from, line.to, (from, _to, { spec }) => {
    if (spec.item && (start === undefined || from < start)) start = from
  })
  return start
}

// The line whose mark the caret is in front of.
function lineAtMark(state: EditorState) {
  const { main, ranges } = state.selection
  if (!main.empty || ranges.length > 1 || state.readOnly) return
  const line = state.doc.lineAt(main.head)
  return markStart(state, line) === main.head ? line : undefined
}

/**
 * Backspace in front of a mark takes the line break above, as Delete does at the end of
 * that line: an empty line goes, and text is joined to the text above. On an empty first
 * line, which has nothing above it, it takes that line.
 */
export const deleteAbove: StateCommand = ({ state, dispatch }) => {
  const { doc, selection } = state
  const { main } = selection
  if (main.empty && main.head === 0 && doc.lines > 1 && !doc.line(1).length && state.facet(formatting)) {
    if (state.readOnly) return false
    dispatch(state.update({ changes: { from: 0, to: 1 }, userEvent: 'delete.forward', scrollIntoView: true }))
    return true
  }
  const line = lineAtMark(state)
  if (!line) return false
  if (line.number === 1) return true
  // The rules for a line break don't expect a caret behind the indentation of the line.
  const start = state.update({ selection: { anchor: line.from } }).state
  const tr = start.update({ changes: { from: line.from - 1, to: line.from }, userEvent: 'delete.backward' })
  const { head } = tr.newSelection.main
  dispatch(
    state.update({
      changes: tr.changes,
      selection: {
        anchor: tr.docChanged || head === line.from ? tr.changes.mapPos(main.head, 1) : head,
      },
      userEvent: 'delete.backward',
      scrollIntoView: true,
      filter: false,
    }),
  )
  return true
}

/** Enter in front of a mark adds an empty line above it, in the same quote. */
export const enterAbove: StateCommand = ({ state, dispatch }) => {
  const line = lineAtMark(state)
  if (!line) return false
  const { head } = state.selection.main
  const before = state.sliceDoc(line.from, head)
  const changes = state.changes({
    from: line.from,
    insert: (before.trim() && before) + state.lineBreak,
  })
  dispatch(
    state.update({
      changes,
      selection: { anchor: changes.mapPos(head, 1) },
      userEvent: 'input',
      scrollIntoView: true,
      // The text would go behind the mark.
      filter: false,
    }),
  )
  return true
}
