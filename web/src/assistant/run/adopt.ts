import type { CanvasCall, RunInfo } from '../../api'
import { errorMessage } from '../../lib/errors'
import { left } from '../../lib/left'
import { isBlank } from '../message/drafts'
import type { Pending } from '../state/pageState'
import type { Book } from './book'
import { lookAtCanvas } from './canvas'
import { end, pendingRun, reporter } from './pending'
import { follow, RunError, savedByServer } from './run'

/**
 * Follows a run that this page did not start, or that it lost: after a reload, on
 * another device, or when the server started again. The server makes its changes.
 * Tells whether the answer came.
 */
export async function adopt(
  book: Book,
  id: string,
  info: RunInfo,
  shown = pendingRun(info),
): Promise<boolean> {
  const pending: Pending = { ...shown, started: true }
  const { conversationId: chat, controller, user } = pending
  const { signal } = controller
  const discussion = (info.threadId ?? info.conversationId)!
  // What waits goes out after it.
  book.set(id, { pending, conversationId: book.get(id).conversationId ?? chat, paused: false })
  book.setError(id, discussion, '')
  book.goesOn(id, info)
  let answered = false
  try {
    const watch = {
      update: reporter(book, id, pending),
      look: (call: CanvasCall) => lookAtCanvas(() => book.props.vault, book.props.dark, call),
    }
    const saved = (await follow(info.id, signal, watch, true)) && (await savedByServer(info.id, signal))
    await book.props.vault.sync().catch(() => {})
    answered = true
    if (!saved?.error) return true
    // The owner looks at it first, before the next message goes out.
    book.setError(id, discussion, saved.error)
    book.set(id, { paused: true })
    return false
  } catch (error) {
    if (error === left) return false
    if (error instanceof RunError) book.failed(id, { ...info, error: error.message })
    else book.setError(id, discussion, signal.aborted ? 'Stopped.' : errorMessage(error))
    book.set(id, { paused: true })
    const { prompt } = book.get(id).drafts
    const { model, reasoningEffort } = prompt
    // It can come from another device. Then it must not wait here among other messages.
    if (chat && (signal.aborted || (isBlank(prompt) && book.get(id).conversationId === chat)))
      book.back(id, {
        id: info.id,
        conversationId: chat,
        text: pending.user.text,
        passages: user.passages,
        page: info.pageId,
        model,
        reasoningEffort,
      })
    return false
  } finally {
    await end(book, id, pending, answered, !signal.aborted)
  }
}
