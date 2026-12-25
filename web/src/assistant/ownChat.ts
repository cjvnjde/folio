import { titleOf } from '../chats/title'
import { chatPending, conversation, type PageState } from './pageState'

/**
 * A chat without a note is a page of its own to the assistant. Its key stands where
 * the ID of a note does, also for what the device keeps. No ID has a colon.
 */
const prefix = 'chat:'

export const keyOf = (chat: string) => prefix + chat

/** The chat that a key is about, or nothing for the ID of a note. */
export const chatOf = (key: string) => (key.startsWith(prefix) ? key.slice(prefix.length) : undefined)

/** Where a message belongs: to its note, or to the chat itself. */
export const pageOf = ({
  documentId,
  conversationId = '',
}: {
  documentId?: string
  conversationId?: string
}) => documentId || keyOf(conversationId)

/** What a chat is called: its name, or else how it starts. Nothing before the first message. */
export function chatTitle(page: PageState) {
  const chat = conversation(page)
  return chat?.title || titleOf(chat?.messages[0]?.text ?? chatPending(page)?.user.text)
}
