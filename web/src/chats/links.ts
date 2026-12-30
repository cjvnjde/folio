import type { ChatInfo } from '../api'
import { withoutEscapes } from '../lib/text'
import { chatAddress } from '../vault/address'

// A message can point at another chat. Its text has a link there, with an "@" and the name that
// the chat had then: "@[Slow films](/chat/ID)". So it still leads to the right chat when that has
// another name, or shares its name with one. A person sees only "@Slow films". The server reads
// the same (internal/ai/recall.go).

type Named = Pick<ChatInfo, 'id' | 'documentId' | 'folder'>

export interface ChatLink {
  from: number
  to: number
  title: string
  address: string
}

const link =
  /@\[((?:\\.|[^\\[\]\n])*)\]\((\/chat\/[\w-]+(?:\?(?:note|folder)=[\w-]+)?|\/n\/[\w-]+#chat-[\w-]+)\)/g

/** Where a chat opens: on a page of its own, in its folder, or with its note. */
export const addressOfChat = ({ id, documentId, folder }: Named) =>
  documentId && !folder
    ? `/n/${encodeURIComponent(documentId)}#chat-${id}`
    : chatAddress({ id, documentId, folder })

/** The chat that an address leads to, if it is one of a chat. That of a note or folder can have the page to itself. */
export function chatAt(address: string | null | undefined): Named | undefined {
  const [, own, kind, home, documentId, id] =
    /^(?:\/chat\/([\w-]+)(?:\?(note|folder)=([\w-]+))?|\/n\/([\w-]+)#chat-([\w-]+))$/.exec(address ?? '') ??
    []
  if (own)
    return home ? { id: own, documentId: home, ...(kind === 'folder' && { folder: true }) } : { id: own }
  return id ? { id, documentId } : undefined
}

/** What stands for a chat in a message after the "@". */
export function linkToChat(chat: ChatInfo) {
  // Its name can have the marks of Markdown, or an "@" with the name of a file.
  const name = chat.title.replace(/[\\[\]*_`~<>&|@]/g, '\\$&')
  return `[${name}](${addressOfChat(chat)})`
}

/** The chats that a message points at. */
export const chatLinks = (text: string): ChatLink[] =>
  Array.from(text.matchAll(link), ({ 0: { length }, 1: name, 2: address, index }) => ({
    from: index,
    to: index + length,
    title: withoutEscapes(name),
    address,
  }))

/** A message with only the names of the chats, which can have backslashes as other Markdown does. */
export const withChatNames = (text: string) => text.replace(link, '@$1')
