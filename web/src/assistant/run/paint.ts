import { reportOutcome, returnChanges, stopRun, type NewPicture, type RunEvent } from '../../api'
import type { EditorRef } from '../../editor/types'
import { left } from '../../lib/left'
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
  const [requestId, by] = [crypto.randomUUID(), crypto.randomUUID()]
  let made: RunEvent | undefined
  try {
    const request = { requestId, documentId: doc.id, baseRevision, text, prompt, newPicture }
    made = await run(request, signal)
    // The file of the picture is on the server. It comes first, because the note can be left at any
    // moment, and nobody else puts the picture there once this page has taken it.
    await vault.sync()
    if (!made) return
    signal.throwIfAborted()
    if ((await claim(requestId, { by }, signal)).taken) {
      void reportOutcome(requestId, 'applied').catch(() => {})
      return made.reply
    }
    await vault.sync()
  } catch (error) {
    // The server can have given it to this page already.
    if (made && signal.reason === left) void returnChanges(requestId, by).catch(() => {})
    // The owner reads here why it failed, and can try again.
    if (error instanceof RunError) void stopRun(requestId).catch(() => {})
    throw error
  }
}
