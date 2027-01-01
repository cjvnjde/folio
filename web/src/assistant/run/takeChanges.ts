import type { ChangesSaved, RunEvent } from '../../api'
import { left } from '../../lib/left'
import { applyAnswer, type Applied } from './applyAnswer'
import type { Request } from './ask'
import type { Book } from './book'
import type { Debt } from './debts'
import type { Progress } from './pending'
import { claim } from './run'

// Who makes the changes of an answer: this page or the server, and never both.
//
// The server keeps them until somebody takes them (internal/ai/saving.go). It gives them to this
// page with `taken`, and to nobody else after that. From then on it is this page that makes them,
// also when the owner has gone to another note. Before that, or without that word, they are made
// twice if it does. So whether the page should have them is asked once, right before it takes them,
// and never again until `tellOutcome` ends it. A page that is closed in between leaves them to the
// server: see debts.ts.

/** Who has made the changes of an answer, and what became of them. */
export interface Taken {
  /** Nobody when there was nothing to take. */
  by?: 'page' | 'server'
  applied?: Applied
  /** What this page still has to tell the server. */
  debt?: Debt
}

// This page takes them while it shows the note or the chat.
async function wanted(book: Book, request: Request) {
  if (!request.current()) return
  const debt = await book.debts.owe(request)
  if (request.current()) return debt
  await debt.end()
}

async function byServer(book: Book, { outcome, error }: ChangesSaved): Promise<Taken> {
  await book.props.vault.sync()
  return { by: 'server', applied: outcome && { outcome, error } }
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
  const debt = await wanted(book, request)
  if (!debt) return byServer(book, await claim(request.id, {}, request.signal, progress))
  const { by, signal, begin } = debt
  try {
    const saved = await claim(request.id, { by }, signal, progress)
    if (!saved.taken) {
      await debt.end()
      return await byServer(book, saved)
    }
    const apply = () => applyAnswer(book, { ...request, signal }, result, begin)
    const applied = changes ? await book.inTurn(signal, apply) : undefined
    // The answer to a comment is a change as well.
    if (request.thread) await begin()
    return { by: 'page', applied, debt }
  } catch (error) {
    if (signal.reason === left) await debt.giveBack()
    else if (signal.aborted) await debt.tell('skipped')
    else debt.leave()
    throw error
  }
}

/**
 * Tells the server what became of the changes that this page took, once their answer is kept. When
 * the page was closed before it was, the server keeps it.
 */
export async function tellOutcome(book: Book, request: Request, { debt, applied }: Taken, kept = true) {
  if (!debt) return
  const { key, thread, discussion, signal } = request
  if (!kept && signal.reason === left) return debt.giveBack()
  const known = await debt.tell(applied?.outcome ?? 'applied')
  if (!known && !thread)
    book.setError(key, discussion, 'Could not confirm the change status in chat history.', `${request.id}-ai`)
}
