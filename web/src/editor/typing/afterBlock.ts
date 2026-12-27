import { StateEffect, StateField, type EditorState, type StateCommand } from '@codemirror/state'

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

/** Enter after a block adds a line below it. */
export const enterAfter: StateCommand = ({ state, dispatch }) => {
  const { head } = state.selection.main
  if (state.readOnly || state.selection.ranges.length > 1 || !isAfter(state, head)) return false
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
