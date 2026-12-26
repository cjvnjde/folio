import { useState } from 'react'
import { readStored, store } from '../lib/storage'

/** A chat without a note: where it shows, and what the app does about it. */
export interface OwnChat {
  id: string
  /** Whether it was made here and has no message yet. */
  fresh: boolean
  /** The page, and the bar above it for the name of the chat. */
  host: HTMLElement | null
  bar: HTMLElement | null
  create: () => void
  /** Tells what the chat is called, or nothing before its first message. */
  onTitle: (id: string, title: string) => void
}

const newChat = 'New chat'

/**
 * The chat without a note that is open on the page. The browser keeps the ID of the new
 * chat under the key until its first message, so what is written there is found again.
 */
export function useOwnChat({
  enabled,
  newKey,
  page,
  openPage,
  focus,
}: {
  enabled: boolean
  newKey: string
  /** The chat that the address names. */
  page: string
  openPage: (id: string) => Promise<boolean>
  /** Puts the caret into the chat that is open already. */
  focus: () => void
}) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [bar, setBar] = useState<HTMLElement | null>(null)
  const [named, setNamed] = useState({ id: '', title: '' })
  const [news, onNews] = useState<string[]>([])

  function fresh() {
    const id = readStored(newKey) ?? crypto.randomUUID()
    store(newKey, id)
    return id
  }
  async function open(id: string) {
    if ((await openPage(id)) && id === page) focus()
  }
  const create = () => open(fresh())
  const isFresh = !!page && readStored(newKey) === page
  const own: OwnChat | undefined =
    enabled && page
      ? {
          id: page,
          fresh: isFresh,
          host,
          bar,
          create: () => void create(),
          onTitle(id, title) {
            setNamed({ id, title })
            if (title && readStored(newKey) === id) store(newKey, null)
          },
        }
      : undefined
  return {
    own,
    /** What the chat on the page is called. Nothing until that is known. */
    title: named.id === page ? named.title || newChat : isFresh ? newChat : '',
    open,
    create,
    setHost,
    setBar,
    news,
    onNews,
  }
}
