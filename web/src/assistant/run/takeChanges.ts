import { reportOutcome, type RunEvent } from '../../api'
import { applyAnswer, type Applied } from './applyAnswer'
import type { Request } from './ask'
import type { Book } from './book'
import type { Progress } from './pending'
import { claim } from './run'

// Who makes the changes of an answer: this page or the server, and never both.
//
// The server keeps them until somebody takes them (internal/ai/saving.go). It gives them to this
// page with `taken`, and to nobody else after that. From then on they are lost unless this page
// makes them, also when the owner has gone to another note. Before that, or without that word, they
// are made twice if it does. So whether the page should have them is asked once, right before it
// takes them, and never again until `tellOutcome` ends it.

/** Who has made the changes of an answer, and what became of them. */
export interface Taken {
  /** Nobody when there was nothing to take. */
  by?: 'page' | 'server'
  applied?: Applied
}

/**
 * Makes the changes of an answer, or lets the server do it. The server also keeps the answer to a
 * comment until somebody has taken it, because that goes into the note.
 */
export async function takeChanges(
  book: Book,
  request: Request,
  result: RunEvent,
  progress: (update: Progress) => void,
): Promise<Taken> {
  const changes = !!(result.edits?.length || result.actions?.length)
  if (changes) progress({ progress: 'Applying changes…' })
  if (!changes && !request.thread) return {}
  // This page takes them while it shows the note or the chat.
  const name = request.current() ? { by: crypto.randomUUID() } : {}
  const saved = await claim(request.id, name, request.signal, progress)
  if (saved.taken)
    return { by: 'page', applied: changes ? await applyAnswer(book, request, result) : undefined }
  await book.props.vault.sync()
  const { outcome, error } = saved
  return { by: 'server', applied: outcome && { outcome, error } }
}

/** Tells the server what became of the changes that this page took, once their answer is kept. */
export async function tellOutcome(book: Book, request: Request, { by, applied }: Taken) {
  if (by !== 'page') return
  const { id, key, thread, discussion } = request
  try {
    await reportOutcome(id, applied?.outcome ?? 'applied', AbortSignal.timeout(5000))
  } catch {
    if (!thread) book.setError(key, discussion, 'Could not confirm the change status in chat history.')
  }
}
