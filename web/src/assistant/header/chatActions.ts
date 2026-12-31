import { renameChat, type Conversation } from '../../api'
import { titleOf } from '../../chats/title'
import { telling } from '../../lib/errors'
import { chatOf } from '../state/ownChat'
import type { Surface } from '../state/types'

/** What the owner can do with a chat, wherever its name shows. */
export function chatActions({ book, doc, options }: Omit<Surface, 'page'>) {
  return {
    rename: async (id: string, title: string) => {
      await telling(renameChat(id, title), options.onError)
      book.named(doc.id, id, title)
    },
    /** Asks first. */
    remove: ({ id, title, messages: [first] }: Conversation) => {
      const documentId = chatOf(doc.id) ? undefined : doc.id
      const folder = doc.kind === 'folder' || undefined
      options.removeChat({
        id,
        title: title || titleOf(first?.text),
        at: first?.at ?? '',
        documentId,
        folder,
      })
    },
  }
}
