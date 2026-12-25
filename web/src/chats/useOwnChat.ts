import { useState } from 'react'
import type { ChatInfo } from '../api'
import type { OwnChat } from '../assistant/types'
import { readStored, store } from '../lib/storage'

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
  remove,
}: {
  enabled: boolean
  newKey: string
  /** The chat that the address names. */
  page: string
  openPage: (id: string) => Promise<boolean>
  /** Puts the caret into the chat that is open already. */
  focus: () => void
  remove: (chat: ChatInfo) => void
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
  const own: OwnChat | undefined =
    enabled && page
      ? {
          id: page,
          host,
          bar,
          create: () => void create(),
          remove,
          onTitle(id, title) {
            setNamed({ id, title })
            if (title && readStored(newKey) === id) store(newKey, null)
          },
        }
      : undefined
  return {
    own,
    /** What the chat on the page is called. */
    title: (named.id === page && named.title) || 'New chat',
    open,
    create,
    setHost,
    setBar,
    news,
    onNews,
  }
}
