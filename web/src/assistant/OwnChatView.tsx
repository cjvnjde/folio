import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import type { OwnChat } from '../chats/useOwnChat'
import type { Book } from './book'
import { Composer } from './Composer'
import { chatTitle, isNew, keyOf } from './ownChat'
import type { AssistantProps, Subject } from './types'

const nothing = { current: null }

/** A chat without a note, on a page of its own. */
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
  const key = keyOf(own.id)
  const page = useSyncExternalStore(book.subscribe, () => book.get(key))
  const doc = useMemo<Subject>(() => ({ id: key, path: '', text: '' }), [key])
  const { vault } = options
  const available = vault.online && !vault.expired
  useLayoutEffect(() => {
    void book.load(key)
  }, [book, key, available])
  const { host } = own
  const title = chatTitle(page)
  const known = !!title || isNew(page, own)
  const tell = useEffectEvent(() => own.onTitle(own.id, title))
  useEffect(() => {
    if (known) tell()
  }, [own.id, title, known])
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
      insertPassage={nothing}
      expanded
      expand={() => {}}
      close={() => {}}
    />,
    host,
  )
}
