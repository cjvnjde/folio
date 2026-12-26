import { renameChat, type Conversation } from '../api'
import { titleOf } from '../chats/title'
import { errorMessage } from '../lib/errors'
import type { Surface } from './types'

/** What the owner can do with a chat, wherever its name shows. */
export function chatActions({ book, doc, options }: Omit<Surface, 'page'>) {
  return {
    rename: async (id: string, title: string) => {
      try {
        await renameChat(id, title)
        book.named(doc.id, id, title)
      } catch (error) {
        options.onError(errorMessage(error))
        throw error
      }
    },
    /** Asks first. */
    remove: ({ id, title, messages: [first] }: Conversation) => {
      const documentId = doc.path ? doc.id : undefined
      options.removeChat({ id, title: title || titleOf(first?.text), at: first?.at ?? '', documentId })
    },
  }
}
