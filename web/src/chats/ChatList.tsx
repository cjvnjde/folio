import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { ContextMenu } from '@base-ui/react/context-menu'
import { FileText, MessageCircle, Pencil, Trash2 } from 'lucide-react'
import { renameChat, type ChatInfo, type ChatKind, type Entry } from '../api'
import { pageImage, type PictureSource } from '../icons/pageIcons'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { BackCloses } from '../ui/BackCloses'
import { indent } from '../ui/indent'
import { menuKey } from '../ui/menuKey'
import { shareTouch } from '../ui/typing'
import { period } from '../vault/dates'
import { standalone } from '../vault/projects'
import { ChatName } from './ChatName'
import { useChats } from './useChats'
import './chats.css'

const none = { all: 'No chats yet', own: 'No chats without a note', note: 'No chats in notes' }

/** The chats in the sidebar by day. Those of a note have its icon and its name. */
export const ChatList = memo(function ChatList({
  kind,
  shown,
  online,
  watch,
  notes,
  paths,
  vault,
  active,
  news,
  open,
  remove,
  onError,
}: {
  kind: ChatKind
  shown: boolean
  online: boolean
  watch: Vault['watch']
  /** The notes by their ID, for the names of those that have a chat. */
  notes: Map<string, Entry>
  /** The files by their path, for the pictures that notes have as icons. */
  paths: Map<string, Entry>
  vault: PictureSource
  /** The chat that is open. */
  active: string
  /** Those that have something new to read or to answer. */
  news: string[]
  open: (chat: ChatInfo) => void
  /** Asks before it deletes one for good. */
  remove: (chat: ChatInfo) => void
  onError: (message: string) => void
}) {
  const { chats, known, more, error, refresh } = useChats(kind, shown && online, watch)
  const list = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState('')
  const [renaming, setRenaming] = useState('')
  const [context, setContext] = useState('')
  // The menu keeps its items while it closes.
  const menuChat = useRef<ChatInfo>(undefined)
  if (context) menuChat.current = chats.find(({ id }) => id === context)
  const has = (id: string) => chats.some((chat) => chat.id === id)
  const tabStop = has(focus) ? focus : has(active) ? active : chats[0]?.id

  const rowElement = (id: string) =>
    list.current?.querySelector<HTMLElement>(`[data-chat="${CSS.escape(id)}"]`)
  const activeShown = shown && has(active)
  useLayoutEffect(() => {
    if (activeShown) rowElement(active)?.scrollIntoView({ block: 'nearest' })
  }, [active, activeShown])

  // Does what a key says. False leaves the key to the rest of the app.
  function press(event: KeyboardEvent<HTMLElement>, chat: ChatInfo) {
    if (event.altKey || event.ctrlKey || event.metaKey) return false
    if (menuKey(event)) return true
    const rows = [...list.current!.querySelectorAll<HTMLElement>('button[data-chat]')]
    const row = rows.indexOf(event.currentTarget)
    switch (event.key) {
      case 'ArrowDown':
        rows[row + 1]?.focus()
        return true
      case 'ArrowUp':
        rows[row - 1]?.focus()
        return true
      case 'Home':
        rows[0].focus()
        return true
      case 'End':
        rows[rows.length - 1].focus()
        return true
      case 'F2':
        setRenaming(chat.id)
        return true
      case 'Delete':
      case 'Backspace': // The delete key of a Mac.
        remove(chat)
        return true
    }
    return false
  }

  function row(chat: ChatInfo) {
    const { id, title, documentId } = chat
    const entry = documentId && notes.get(documentId)
    const { title: note, icon } = entry ? standalone(entry) : { title: '', icon: '' }
    const glyph = (
      <span className="fn-glyph" aria-hidden="true">
        {entry ? (
          pageImage(paths, entry, vault) || icon || <FileText size={16} />
        ) : (
          <MessageCircle size={16} />
        )}
      </span>
    )
    if (renaming === id)
      return (
        <div className="fn-item" style={indent(1)}>
          {glyph}
          <div className="fn-rename">
            <ChatName
              title={title}
              save={async (name) => {
                try {
                  await renameChat(id, name)
                } catch (reason) {
                  onError(errorMessage(reason))
                  throw reason
                }
                await refresh()
              }}
              close={(byKey) => {
                flushSync(() => setRenaming(''))
                if (byKey) rowElement(id)?.focus()
              }}
            />
          </div>
        </div>
      )
    return (
      <button
        className="fn-item"
        style={indent(1)}
        data-chat={id}
        data-context={context === id || undefined}
        title={note ? `${title} · ${note}` : title}
        aria-current={id === active ? 'page' : undefined}
        aria-haspopup="menu"
        tabIndex={id === tabStop ? 0 : -1}
        onFocus={() => setFocus(id)}
        onClick={() => open(chat)}
        onKeyDown={(event) => {
          if (!press(event, chat)) return
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        {glyph}
        <span className="fn-label">
          {title}
          {note && <small>{note}</small>}
        </span>
        {(news.includes(id) || chat.asks) && id !== active ? (
          <span
            className="chat-mark ai-unread"
            role="img"
            aria-label={chat.asks ? 'Waits for your answer' : 'New answer'}
          />
        ) : (
          chat.running && <span className="chat-mark chat-running" role="img" aria-label="Working" />
        )}
      </button>
    )
  }

  const days = new Map<string, ChatInfo[]>()
  for (const chat of chats) {
    const day = period(chat.at)
    days.set(day, [...(days.get(day) ?? []), chat])
  }
  const empty = !online && !known ? 'Chats need a connection' : known ? none[kind] : error || 'Loading chats…'
  return (
    <ContextMenu.Root
      onOpenChange={(open, details) => {
        if (!open) {
          if (details.reason === 'escape-key') rowElement(context)?.focus()
          setContext('')
          return
        }
        const { target } = details.event
        const row = target instanceof Element && target.closest<HTMLElement>('[data-chat]')
        if (!row) return details.cancel()
        row.focus({ preventScroll: true })
        setContext(row.dataset.chat!)
      }}
    >
      <ContextMenu.Trigger ref={list} className="chat-list" onTouchStart={shareTouch}>
        {!chats.length && (
          <p className={known ? 'fn-tree-empty' : 'fn-tree-empty chat-wait'} role="status">
            {empty}
          </p>
        )}
        {[...days].map(([day, chats]) => (
          <section key={day} aria-label={day}>
            <h2>{day}</h2>
            <ul>
              {chats.map((chat) => (
                <li key={chat.id}>{row(chat)}</li>
              ))}
            </ul>
          </section>
        ))}
        {more && (
          <button className="chat-more" onClick={more}>
            Show more
          </button>
        )}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="fn-context" sideOffset={3}>
          <ContextMenu.Popup className="menu" aria-label={menuChat.current?.title} finalFocus={false}>
            <ContextMenu.Item onClick={() => setRenaming(menuChat.current!.id)}>
              <Pencil size={16} /> Rename<kbd>F2</kbd>
            </ContextMenu.Item>
            <ContextMenu.Separator />
            <ContextMenu.Item className="danger" onClick={() => remove(menuChat.current!)}>
              <Trash2 size={16} /> Delete
            </ContextMenu.Item>
            <BackCloses />
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
})
