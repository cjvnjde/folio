import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { ApartChat } from '../../chats/useOwnChat'
import type { Book } from '../run/book'
import { chatTitle, isNew } from '../state/ownChat'
import type { PageState } from '../state/pageState'
import type { AssistantProps } from '../state/types'

/**
 * Loads a chat that shows without its note, tells the app what it is called, and keeps the
 * two together: the app says which chat shows, until the owner takes another one of the same note.
 */
export function useApartChat(
  book: Book,
  key: string,
  page: PageState,
  { vault }: Pick<AssistantProps, 'vault'>,
  chat?: ApartChat,
) {
  const available = vault.online && !vault.expired
  const isApart = !!chat
  useLayoutEffect(() => {
    if (isApart) void book.load(key)
  }, [book, key, available, isApart])

  const told = useRef<string>(undefined)
  const change = useEffectEvent((id: string) => chat?.change(id))
  const { id, documentId } = chat ?? {}
  const { conversationId: open } = page
  useLayoutEffect(() => {
    if (!id || !documentId) return
    if (open && open !== id && told.current === id) return change(open)
    told.current = id
    if (open !== id) book.selectChat(documentId, id)
  }, [book, id, documentId, open])

  const title = chatTitle(page)
  const known = !!title || isNew(page, chat)
  const tell = useEffectEvent(() => id && chat?.onTitle(id, title))
  useEffect(() => {
    if (known) tell()
  }, [id, title, known])
}
