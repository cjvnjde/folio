import type { ChangeSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { errorMessage } from '../../lib/errors'
import { buffer, BufferText, changesBetween } from './buffer'
import { workspace } from './presentation'

/**
 * Makes an edit in a note that was left while something for it was on its way. The view has the
 * text as it was then, which the edit is for. What happened to the note since then stays.
 * `what` names it in the message when that fails.
 */
export async function editLeft({ state }: EditorView, what: string, edit: ChangeSpec) {
  const { doc, editNote, onError } = state.facet(workspace)!.props()
  const seen = state.field(buffer)
  try {
    await editNote(doc.id, (text) => {
      const since = changesBetween(seen.text, text)
      const changes = state.changes(edit).map(since)
      return new BufferText(text, seen.newline).edit(changes, changes.apply(since.apply(state.doc))).text
    })
  } catch (error) {
    onError(`Could not put ${what} into the note. ${errorMessage(error)}`)
  }
}
