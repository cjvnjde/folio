import { useEffect, useSyncExternalStore, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { OwnChat } from '../chats/useOwnChat'
import type { Book } from './run/book'
import { Composer } from './Composer'
import { pageOf, useSubject } from './state/ownChat'
import type { AssistantProps } from './state/types'

const nothing = { current: null }

/** A chat that has the page to itself. */
export function OwnChatView({
  book,
  options,
  own,
  input,
}: {
  book: Book
  options: AssistantProps
  own: OwnChat
  input: RefObject<HTMLElement | null>
}) {
  const key = pageOf({ documentId: own.documentId, conversationId: own.id })
  const page = useSyncExternalStore(book.subscribe, () => book.get(key))
  const doc = useSubject(key, options)
  const { host } = own
  // Who opens a chat wants to write, but a touch keyboard would cover what is there to read.
  useEffect(() => {
    if (host && !window.matchMedia('(pointer: coarse)').matches) input.current?.focus({ preventScroll: true })
  }, [host, key, input])
  if (!host) return null
  return createPortal(
    <Composer
      key={key}
      {...{ book, page, doc, input }}
      options={{ ...options, chatHost: host, selection: null, rect: null }}
      insertPart={nothing}
      expanded
      expand={() => {}}
      minimize={() => {}}
      close={() => {}}
    />,
    host,
  )
}
