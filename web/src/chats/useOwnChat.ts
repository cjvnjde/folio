import { useRef, useState } from 'react'
import type { ChatInfo } from '../api'
import { readStored, store } from '../lib/storage'

/** What it takes to find a chat. */
export type ChatPlace = Pick<ChatInfo, 'id' | 'documentId' | 'folder'>

/**
 * A chat that shows somewhere else than with its note: on the whole page, or beside whatever is
 * open. Many have no note, or belong to a folder.
 */
export interface ApartChat extends ChatPlace {
  /** Whether it was made here and has no message yet. */
  fresh: boolean
  /** Makes a new chat in the same place (standalone, or in the same folder). */
  create: () => void
  /** Another chat of its note or folder takes its place. */
  change: (id: string) => void
  /** Tells what the chat is called, or nothing before its first message. */
  onTitle: (id: string, title: string) => void
}

/** A chat on the whole page. */
export interface OwnChat extends ApartChat {
  /** The page, and the places in the bar above it for the chat's title and its tools. */
  host: HTMLElement | null
  crumb: HTMLElement | null
  tools: HTMLElement | null
  /** Goes back to a note, with the chat beside it. Only if there is one to go to. */
  goBeside?: () => void
  /** Goes back to its note, with the chat floating over it. Only for a note's own chat. */
  goOver?: () => void
}

/** A chat that stays at the right while the owner goes from note to note. */
export interface BesideChat extends ApartChat {
  /** Lets it go with its panel. It is there until that is gone. */
  close: () => void
}

const newChat = 'New chat'

/**
 * The chat that is open on the whole page or beside the notes. The browser keeps the ID of the
 * new chat without a note under the key until its first message, so what is written there is
 * found again.
 */
export function useOwnChat({
  enabled,
  newKey,
  trusted = false,
  page,
  openPage,
  focus,
}: {
  enabled: boolean
  newKey: string
  /** Only trusted browsers may keep the draft chat ID in localStorage. */
  trusted?: boolean
  /** The chat that the address names. */
  page?: ChatPlace
  /** Gives a chat the whole page. In place of another one, that is no step in the history. */
  openPage: (chat: ChatPlace, instead?: boolean) => Promise<boolean>
  /** Puts the caret into the chat that is open already. */
  focus: () => void
}) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [crumb, setCrumb] = useState<HTMLElement | null>(null)
  const [tools, setTools] = useState<HTMLElement | null>(null)
  const [named, setNamed] = useState({ id: '', title: '' })
  const [news, onNews] = useState<string[]>([])
  const [kept, setKept] = useState<ChatPlace>()
  const [closing, setClosing] = useState(false)
  const draftId = useRef<string | null>(null)
  const freshFolder = useRef<{ folder: string; id: string } | null>(null)

  const readNew = () => (trusted ? readStored(newKey) : draftId.current)
  const writeNew = (id: string | null) => {
    draftId.current = id
    if (trusted) store(newKey, id)
  }

  /** Keeps a chat beside the notes that are open from now on, or none any more. */
  function keepBeside(chat?: ChatPlace) {
    setClosing(false)
    setKept(chat)
  }

  function fresh() {
    const id = readNew() ?? crypto.randomUUID()
    writeNew(id)
    return id
  }
  function freshIn(folder: string) {
    if (freshFolder.current?.folder === folder) return freshFolder.current.id
    const id = crypto.randomUUID()
    freshFolder.current = { folder, id }
    return id
  }
  async function open(chat: ChatPlace) {
    if ((await openPage(chat)) && chat.id === page?.id) focus()
  }
  const create = () => open({ id: fresh() })
  const createInFolder = (folderId: string) =>
    open({ id: freshIn(folderId), documentId: folderId, folder: true })
  const apart = (chat: ChatPlace) => ({
    ...chat,
    fresh:
      (!chat.documentId && readNew() === chat.id) || (!!chat.folder && freshFolder.current?.id === chat.id),
    onTitle(id: string, title: string) {
      setNamed({ id, title })
      if (title && readNew() === id) writeNew(null)
      if (title && freshFolder.current?.id === id) freshFolder.current = null
    },
  })
  const own: Omit<OwnChat, 'goBeside' | 'goOver'> | undefined =
    enabled && page
      ? {
          ...apart(page),
          host,
          crumb,
          tools,
          create: () => void (page.folder && page.documentId ? createInFolder(page.documentId) : create()),
          change: (id) => void openPage({ ...page, id }, true),
        }
      : undefined
  const beside: BesideChat | undefined =
    enabled && !page && kept
      ? {
          ...apart(kept),
          create: () =>
            keepBeside(
              kept.folder && kept.documentId
                ? { id: freshIn(kept.documentId), documentId: kept.documentId, folder: true }
                : { id: fresh() },
            ),
          change: (id) => keepBeside({ ...kept, id }),
          close: () => setClosing(true),
        }
      : undefined
  return {
    own,
    beside,
    keepBeside,
    /** Whether the one beside the notes only waits for its panel to be gone. */
    closing,
    /** What the chat on the page is called. Nothing until that is known. */
    title: page && named.id === page.id ? named.title || newChat : own?.fresh ? newChat : '',
    open,
    create,
    createInFolder,
    setHost,
    setCrumb,
    setTools,
    news,
    onNews,
  }
}

export type OwnChats = ReturnType<typeof useOwnChat>
