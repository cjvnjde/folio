import type { CanvasCall, RunInfo } from '../../api'
import { errorMessage } from '../../lib/errors'
import { left } from '../../lib/left'
import { isBlank } from '../message/drafts'
import { shownChat, type Pending } from '../state/pageState'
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
  const { conversationId: chat, controller, user } = shown
  const page = book.get(id)
  // An older server doesn't say what it follows when that is the last message.
  const { after = chat && (shownChat(page, chat).last ?? '') } = shown
  const pending: Pending = { ...shown, after, started: true }
  const { signal } = controller
  const discussion = (info.threadId ?? info.conversationId)!
  const answer = `${info.id}-ai`
  book.begin(id, pending, { conversationId: page.conversationId ?? chat })
  // What waits goes out after it.
  if (chat) book.release(id, chat, answer)
  book.setError(id, discussion, '')
  book.goesOn(id, info)
  let answered = false
  let fine = false
  try {
    const watch = {
      update: reporter(book, id, pending),
      look: (call: CanvasCall) => lookAtCanvas(() => book.props.vault, book.props.dark, call),
    }
    const saved = (await follow(info.id, signal, watch, true)) && (await savedByServer(info.id, signal))
    await book.props.vault.sync().catch(() => {})
    answered = true
    if (!saved?.error) return (fine = true)
    // The owner looks at it first, before the next message goes out.
    book.setError(id, discussion, saved.error, answer)
    return false
  } catch (error) {
    if (error === left) return false
    if (error instanceof RunError) book.failed(id, { ...info, error: error.message })
    else book.setError(id, discussion, signal.aborted ? 'Stopped.' : errorMessage(error), after)
    const { prompt } = book.get(id).drafts
    const { model, reasoningEffort } = prompt
    // It can come from another device. Then it must not wait here among other messages.
    const isFree = isBlank(prompt) && book.get(id).conversationId === chat
    if (chat && !book.remains(id, pending) && (signal.aborted || isFree))
      book.back(id, {
        id: info.id,
        conversationId: chat,
        after,
        text: pending.user.text,
        passages: user.passages,
        page: info.pageId,
        model,
        reasoningEffort,
      })
    return false
  } finally {
    if (!fine && signal.reason !== left) book.hold(id, pending, answered)
    await end(book, id, pending, answered, !signal.aborted)
  }
}
