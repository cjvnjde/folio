import { reportOutcome, stopRun, type NewPicture } from '../../api'
import type { EditorRef } from '../../editor/types'
import type { Vault } from '../../sync/types'
import { abortable } from './abortable'
import { claim, run, RunError } from './run'

/**
 * Has a picture made for a place in the note. The server puts it there when the note is
 * no longer open. Gives the Markdown for this page to put there, or nothing when it is in
 * the note already.
 */
export async function paint(
  { vault, editor }: { vault: Vault; editor: EditorRef },
  prompt: string,
  newPicture: NewPicture,
  signal: AbortSignal,
) {
  const { doc } = vault
  if (!doc || !editor.current) throw new Error('The note is no longer open.')
  const text = editor.current.getText()
  if (!doc.revision) {
    await abortable(vault.flush(), signal)
    await abortable(vault.sync(), signal)
  }
  const baseRevision = doc.revision || (await abortable(vault.read(doc.id), signal)).revision
  if (!baseRevision) throw new Error('Sync this note before you generate a picture.')
  const requestId = crypto.randomUUID()
  try {
    const request = { requestId, documentId: doc.id, baseRevision, text, prompt, newPicture }
    const made = await run(request, signal)
    const mine = made && (await claim(requestId, { by: crypto.randomUUID() }, signal)).taken
    // The file of the picture is on the server.
    await vault.sync()
    if (!mine) return
    void reportOutcome(requestId, 'applied').catch(() => {})
    return made.reply
  } catch (error) {
    // The owner reads here why it failed, and can try again.
    if (error instanceof RunError) void stopRun(requestId).catch(() => {})
    throw error
  }
}
