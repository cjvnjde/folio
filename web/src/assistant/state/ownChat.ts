import { useMemo } from 'react'
import type { Entry } from '../../api'
import { titleOf } from '../../chats/title'
import type { ApartChat } from '../../chats/useOwnChat'
import { allChats, type PageState } from './pageState'
import type { AssistantProps, Subject } from './types'

/**
 * A chat without a note is a page of its own to the assistant. Its key stands where
 * the ID of a note does, also for what the device keeps. No ID has a colon.
 */
const prefix = 'chat:'

export const keyOf = (chat: string) => prefix + chat

/** The chat that a key is about, or nothing for the ID of a note or folder. */
export const chatOf = (key: string) => (key.startsWith(prefix) ? key.slice(prefix.length) : undefined)

/** The folder that a chat belongs to, if any. */
export function folderOf(key: string, entries: Entry[]) {
  if (!key || chatOf(key)) return undefined
  const entry = entries.find(({ id }) => id === key)
  return entry?.kind === 'folder' && !entry.deleted ? entry : undefined
}

/** A path from which relative links resolve: inside the folder for a folder chat. */
export function sourcePath(doc: Pick<Subject, 'path' | 'kind'>) {
  return doc.kind === 'folder' && doc.path ? `${doc.path}/` : doc.path
}

/** The note that is open, with a chat over it or beside it. A chat can have the page to itself. */
export const openNote = ({ own, vault: { doc } }: Pick<AssistantProps, 'own' | 'vault'>) =>
  !own && doc?.kind === 'note' && !doc.deleted ? doc : undefined

/** Where a message belongs: to its note or folder, or to the chat itself. */
export const pageOf = ({
  documentId,
  conversationId = '',
}: {
  documentId?: string
  conversationId?: string
}) => documentId || keyOf(conversationId)

/** What the parts of a chat know of where it belongs. */
export function useSubject(key: string, { vault }: Pick<AssistantProps, 'vault'>) {
  const entry = vault.entries.find(({ id }) => id === key)
  const path = entry?.path ?? ''
  const kind = entry?.kind
  return useMemo<Subject>(() => ({ id: key, path, kind }), [key, path, kind])
}

/** Whether nobody has written in a chat without a note yet. Only the server knows that of most. */
export const isNew = (page: PageState, chat?: ApartChat) =>
  !!chat?.fresh || (page.asking === false && !page.historyError)

/** What a chat is called: its name, or else how it starts. Nothing before the first message. */
export function chatTitle(page: PageState, id = page.conversationId) {
  const chat = allChats(page).find((chat) => chat.id === id)
  return chat?.title || titleOf(chat?.messages[0]?.text)
}
