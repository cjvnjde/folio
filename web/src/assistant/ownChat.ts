import { useMemo } from 'react'
import { titleOf } from '../chats/title'
import type { ApartChat } from '../chats/useOwnChat'
import { allChats, type PageState } from './pageState'
import type { AssistantProps, Subject } from './types'

/**
 * A chat without a note is a page of its own to the assistant. Its key stands where
 * the ID of a note does, also for what the device keeps. No ID has a colon.
 */
const prefix = 'chat:'

export const keyOf = (chat: string) => prefix + chat

/** The chat that a key is about, or nothing for the ID of a note. */
export const chatOf = (key: string) => (key.startsWith(prefix) ? key.slice(prefix.length) : undefined)

/** The note that is open, with a chat over it or beside it. A chat can have the page to itself. */
export const openNote = ({ own, vault: { doc } }: Pick<AssistantProps, 'own' | 'vault'>) =>
  !own && doc?.kind === 'note' && !doc.deleted ? doc : undefined

/** Where a message belongs: to its note, or to the chat itself. */
export const pageOf = ({
  documentId,
  conversationId = '',
}: {
  documentId?: string
  conversationId?: string
}) => documentId || keyOf(conversationId)

/** What the parts of a chat know of where it belongs. */
export function useSubject(key: string, { vault }: Pick<AssistantProps, 'vault'>) {
  const path = vault.entries.find(({ id }) => id === key)?.path ?? ''
  return useMemo<Subject>(() => ({ id: key, path }), [key, path])
}

/** Whether nobody has written in a chat without a note yet. Only the server knows that of most. */
export const isNew = (page: PageState, chat?: ApartChat) =>
  !!chat?.fresh || (page.asking === false && !page.historyError)

/** What a chat is called: its name, or else how it starts. Nothing before the first message. */
export function chatTitle(page: PageState, id = page.conversationId) {
  const chat = allChats(page).find((chat) => chat.id === id)
  return chat?.title || titleOf(chat?.messages[0]?.text)
}
