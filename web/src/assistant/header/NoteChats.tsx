import { useRef, useState, type KeyboardEvent, type SyntheticEvent } from 'react'
import { flushSync } from 'react-dom'
import { Menu } from '@base-ui/react/menu'
import { Check, ChevronDown, MessageSquarePlus, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import type { Conversation } from '../../api'
import { ChatName } from '../../chats/ChatName'
import { titleOf } from '../../chats/title'
import { Popup } from '../../ui/Popup'
import { useHold } from '../../ui/useHold'
import { chatActions } from './chatActions'
import { allChats } from '../state/pageState'
import type { Surface } from '../state/types'

interface Props extends Surface {
  title: string
  empty?: boolean
  label?: string
  menu: { side: 'top' | 'bottom'; refocus: () => void; onOpenChange: (open: boolean) => void }
  /** Per-note toggle for starting a fresh chat when opening the note or reopening chat. */
  fresh?: { on: boolean; set: (on: boolean) => void }
  /** Opens one of the chats, or a new one. */
  open: (chat?: string) => void
}

/**
 * The name of the open chat of a note or folder, and behind it all its chats. The one under
 * the mouse has icons to rename and delete it. On a touchscreen, holding it brings them.
 */
export function NoteChats({
  book,
  page,
  doc,
  options,
  title,
  empty = false,
  label = 'Chats of this note',
  menu,
  fresh,
  open,
}: Props) {
  const list = useRef<HTMLDivElement>(null)
  const popup = useRef<Menu.Root.Actions>(null)
  const [held, setHeld] = useState('')
  const [renaming, setRenaming] = useState('')
  const { rename, remove } = chatActions({ book, doc, options })
  const chats = allChats(page)
  const hold = useHold((target) => {
    const row = target.closest<HTMLElement>('[data-chat]')
    if (!row) return
    setHeld(row.dataset.chat!)
    // The highlight comes with the focus. That stays in the text while a touch keyboard is open.
    if (document.activeElement?.closest('.ai-menu')) row.focus({ preventScroll: true })
  })

  function row(chat: Conversation) {
    const { id } = chat
    const name = chat.title || titleOf(chat.messages[0]?.text)
    const current = id === page.conversationId
    // The server knows it by the first answer.
    const known = page.conversations.includes(chat)
    const actions = {
      rename: () => known && setRenaming(id),
      remove: () => {
        popup.current?.close()
        // The question gives the focus back to where it was, and the menu is gone then.
        menu.refocus()
        remove(chat)
      },
    }
    return (
      <Menu.Item
        key={id}
        className={held === id ? 'is-held' : undefined}
        data-chat={id}
        title={name}
        aria-current={current || undefined}
        aria-keyshortcuts={known ? 'F2 Delete' : 'Delete'}
        onClick={() => open(id)}
        onKeyDown={(event) => press(event, actions)}
      >
        <span className="ai-chat-mark">{current && <Check />}</span>
        {renaming === id ? (
          // The menu would search for what is typed, and take a press for one on the chat.
          <div className="ai-chat-rename" {...own}>
            <ChatName
              title={name}
              save={(title) => rename(id, title)}
              close={(byKey) => {
                flushSync(() => setRenaming(''))
                if (byKey)
                  list.current?.querySelector<HTMLElement>(`[data-chat="${CSS.escape(id)}"]`)?.focus()
              }}
            />
          </div>
        ) : (
          <>
            <span>{name}</span>
            {/* The menu goes from chat to chat with the arrow keys, and has a key for each of these. */}
            <span className="ai-chat-tools" onClick={stop} onMouseUp={stop}>
              {known && (
                <button
                  className="icon"
                  tabIndex={-1}
                  title="Rename"
                  aria-label="Rename"
                  onClick={actions.rename}
                >
                  <Pencil />
                </button>
              )}
              <button
                className="icon"
                tabIndex={-1}
                title="Delete"
                aria-label="Delete"
                onClick={actions.remove}
              >
                <Trash2 />
              </button>
            </span>
          </>
        )}
      </Menu.Item>
    )
  }

  return (
    <Popup
      label={label}
      title={title}
      className={empty ? 'is-empty' : undefined}
      side={menu.side}
      align="start"
      refocus={menu.refocus}
      actions={popup}
      still={!!renaming}
      onOpenChange={(show) => {
        menu.onOpenChange(show)
        if (!show) return
        setHeld('')
        setRenaming('')
        void book.refresh(doc.id)
      }}
      trigger={
        <>
          <span>{title}</span>
          <ChevronDown size={13} />
        </>
      }
    >
      <Menu.Item onClick={() => open()}>
        <MessageSquarePlus /> New chat
      </Menu.Item>
      {fresh && (
        <Menu.CheckboxItem checked={fresh.on} onCheckedChange={fresh.set} closeOnClick>
          <RotateCcw /> New chat on open
          <Menu.CheckboxItemIndicator>
            <Check />
          </Menu.CheckboxItemIndicator>
        </Menu.CheckboxItem>
      )}
      {chats.length > 0 && (
        <>
          <Menu.Separator />
          <Menu.Group
            ref={list}
            className="ai-chats"
            {...hold}
            onPointerDown={(event) => {
              hold.onPointerDown(event)
              // A mouse has the icons already, and a slow click is still one.
              if (event.pointerType === 'mouse') hold.onPointerCancel()
            }}
          >
            {chats.map(row)}
          </Menu.Group>
        </>
      )}
      {page.historyError && (
        <div className="ai-warning" role="alert">
          {page.historyError}
        </div>
      )}
    </Popup>
  )
}

const stop = (event: SyntheticEvent) => event.stopPropagation()
// What happens in a field is not for the menu around it. That would take the focus back, too.
const own = {
  onClick: stop,
  onContextMenu: stop,
  onFocus: stop,
  onKeyDown: stop,
  onMouseDown: stop,
  onMouseUp: stop,
  onPointerDown: stop,
}

/** Does what a key says, as in the list of all chats. */
function press(event: KeyboardEvent, { rename, remove }: { rename: () => void; remove: () => void }) {
  if (event.altKey || event.ctrlKey || event.metaKey) return
  if (event.key === 'F2') rename()
  // Backspace is the delete key of a Mac.
  else if (['Delete', 'Backspace'].includes(event.key)) remove()
  else return
  event.preventDefault()
  event.stopPropagation()
}
