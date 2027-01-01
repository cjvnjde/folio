import type { ChatMessage, RunInfo, RunMessage } from '../../api'
import { left } from '../../lib/left'
import type { Pending } from '../state/pageState'
import type { Book } from './book'

// A message while it is on its way: how it starts, how far it is, and its end.

/**
 * A message of the page's chat or of a comment. The server gives it the same ID
 * (internal/ai/history.go), so its copy of the history replaces this one unseen.
 */
export const message = (requestId: string, author: 'user' | 'ai', text: string): ChatMessage => ({
  id: `${requestId}-${author}`,
  author,
  text,
  at: new Date().toISOString(),
})

/** What is new about a message on its way. */
export type Progress = Partial<Pending> & { message?: RunMessage }

/**
 * Shows how far a message is, but only while it is on its way: a late word of an
 * earlier one changes nothing. What was added to it no longer waits.
 */
export function reporter(book: Book, id: string, pending: Pending) {
  return ({ message, started, joined, ...update }: Progress) => {
    if (book.get(id).pending?.controller !== pending.controller) return
    if (started) Object.assign(pending, { started, joined })
    if (message && message.prompt !== pending.user.text) {
      pending.user = { ...pending.user, text: message.prompt }
      book.unqueue(id, ...message.added)
    }
    book.set(id, { pending: { ...pending, ...update } })
  }
}

/** What a page shows of a run that it did not start. */
export function pendingRun(info: RunInfo): Pending {
  const { id, threadId, conversationId, pageId, prompt, passages, open, at, after } = info
  return {
    ai: true,
    threadId,
    conversationId: threadId ? undefined : conversationId,
    user: { ...message(id, 'user', prompt), at, passages, pageId },
    controller: new AbortController(),
    after: after && `${after}-ai`,
    page: pageId,
    open: open?.id,
  }
}

/**
 * Ends a message. When only the server has its answer, it stays on its way until the history
 * is here, or it would be gone until then. A comment has its answer in the note.
 */
export async function end(book: Book, id: string, pending: Pending, onServer: boolean, refresh: boolean) {
  // A chat that was deleted meanwhile must not come back.
  if (pending.controller.signal.reason === left) return
  const missing = onServer && !!pending.conversationId
  if (!missing) book.over(id, pending)
  if (missing || refresh) await book.refresh(id, missing ? pending : undefined)
  // Not awaited, because the next message can go out already.
  book.catchUp(id)
}
