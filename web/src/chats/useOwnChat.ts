import { useState } from 'react'
import type { ChatInfo } from '../api'
import type { OwnChat } from '../assistant/types'
import { readStored, store } from '../lib/storage'

/**
 * The chat without a note that is open: on the page, or in the right panel beside a note.
 * The browser keeps the ID of the new chat under the key until its first message, so what
 * is written there is found again.
 */
export function useOwnChat({
  enabled,
  newKey,
  page,
  openPage,
  panel,
  showPanel,
  beside,
  focus,
  remove,
}: {
  enabled: boolean
  newKey: string
  /** The chat that the address names. */
  page: string
  openPage: (id: string) => Promise<boolean>
  /** Where the right panel draws a chat, while it does. */
  panel: HTMLElement | null
  showPanel: (show: boolean) => void
  /** Opens the note that the panel would be beside, if there is one. */
  beside?: () => Promise<boolean>
  /** Puts the caret into the chat that is open already. */
  focus: () => void
  remove: (chat: ChatInfo) => void
}) {
  const [inPanel, setInPanel] = useState('')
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
  const shared = {
    remove,
    onTitle(id: string, title: string) {
      setNamed({ id, title })
      if (title && readStored(newKey) === id) store(newKey, null)
    },
  }
  function shown(): OwnChat | undefined {
    if (!enabled) return
    if (page)
      return {
        ...shared,
        id: page,
        host,
        docked: false,
        bar,
        move:
          beside &&
          (() => {
            // It is there already when the note comes, and not the chat of the note.
            setInPanel(page)
            void beside().then((opened) => opened && showPanel(true))
          }),
        close: () => {},
        create: () => void open(fresh()),
      }
    if (!inPanel || !panel) return
    return {
      ...shared,
      id: inPanel,
      host: panel,
      docked: true,
      bar: null,
      move: () => void openPage(inPanel).then((opened) => opened && showPanel(false)),
      close: () => showPanel(false),
      create: () => setInPanel(fresh()),
    }
  }
  return {
    own: shown(),
    /** What the chat on the page is called. */
    title: (named.id === page && named.title) || 'New chat',
    open,
    create: () => open(fresh()),
    /** Gives the panel to the chat of the note. */
    showNoteChat: () => {
      setInPanel('')
      showPanel(true)
    },
    setHost,
    setBar,
    news,
    onNews,
  }
}
