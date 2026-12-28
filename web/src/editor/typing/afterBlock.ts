import { StateEffect, StateField, type EditorState, type StateCommand } from '@codemirror/state'
import { mediaLine } from '../../markdown/grammar'
import { formatting, inMessage } from '../text/presentation'

// A caret after a block, where Enter adds a line below it, also between two blocks
// that touch. Beside a drawn block and below code it has a place of its own in the
// Markdown. The place after a callout is also the end of its text, so this tells the
// two apart.

export const goAfter = StateEffect.define<number>()

export const afterBlock = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(goAfter)) return effect.value
    return tr.docChanged || tr.selection ? null : value
  },
})

/** Whether the caret is after the block that ends here, and not in its text. */
export const isAfter = (state: EditorState, pos: number) => state.field(afterBlock, false) === pos

// Where text goes on after a picture that is selected, as by a click on it. A gallery stays together.
function pastPicture(state: EditorState) {
  const { from, to, empty } = state.selection.main
  if (empty || !state.facet(formatting) || state.facet(inMessage)) return null
  if (!mediaLine.test(state.sliceDoc(from, to))) return null
  const line = state.doc.lineAt(to)
  return mediaLine.test(state.sliceDoc(to, line.to)) ? line.to : to
}

/** Enter after a block adds a line below it. A picture that is selected stays, and the text goes on after it. */
export const enterAfter: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly || state.selection.ranges.length > 1) return false
  const { head } = state.selection.main
  const picture = pastPicture(state)
  // The next rule for Enter adds the line, as an item where the picture is in a list.
  if (picture !== null) dispatch(state.update({ selection: { anchor: picture }, userEvent: 'select' }))
  if (picture !== null || !isAfter(state, head)) return false
  dispatch(
    state.update({
      changes: { from: head, insert: state.lineBreak },
      selection: { anchor: head + 1 },
      userEvent: 'input',
      scrollIntoView: true,
    }),
  )
  return true
}
