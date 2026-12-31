import { compactChat, handoffChat, type CompactChatRequest } from '../../api'
import { errorMessage } from '../../lib/errors'
import { notify, offer } from '../../ui/Toasts'
import type { Book } from './book'
import { chatOf, pageOf } from '../state/ownChat'
import type { Summary } from '../state/pageState'

/**
 * Summarizes the open chat of a page, in its place or as the start of a new one. That can take
 * minutes, and the owner can go anywhere meanwhile. Tells whether it worked.
 */
export async function summarize(
  book: Book,
  id: string,
  chat: string,
  summary: Summary,
  request: CompactChatRequest,
) {
  if (book.get(id).summarizing[chat]) return false
  const works = (now?: Summary) => book.set(id, { summarizing: { ...book.get(id).summarizing, [chat]: now } })
  works(summary)
  try {
    if (summary === 'compact') {
      book.compacted(id, chat, await compactChat(chat, request))
      notify('Chat compacted.')
    } else await startFresh(book, id, chat, request)
    return true
  } catch (error) {
    book.props.onError(errorMessage(error))
    return false
  } finally {
    works()
  }
}

/** The new chat takes the place of the old one, unless the owner is somewhere else by then. */
async function startFresh(book: Book, id: string, chat: string, request: CompactChatRequest) {
  const { conversation, documentId, folder } = await handoffChat(chat, request)
  if (!book.isMounted) return
  const shows = book.chat === id && (!!chatOf(id) || book.get(id).conversationId === chat)
  const key = pageOf({ documentId, conversationId: conversation.id })
  book.addChat(key, conversation)
  // A chat without a note has its page for itself.
  if (shows || chatOf(key)) book.selectChat(key, conversation.id)
  const { own, beside } = book.props
  if (shows) (own ?? beside)?.change(conversation.id)
  else
    offer('The new chat is ready.', 'Open', () =>
      book.props.goToChat({ id: conversation.id, documentId, folder }),
    )
}
