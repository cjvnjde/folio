import { useLayoutEffect, useRef, type RefObject } from 'react'
import { Menu } from '@base-ui/react/menu'
import {
  Check,
  ChevronDown,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Minus,
  PanelRight,
  X,
} from 'lucide-react'
import { titleOf } from '../chats/title'
import { IconPicker } from '../icons/IconPicker'
import { Popup } from '../ui/Popup'
import { noteName } from '../vault/paths'
import { focusWithoutKeyboard } from './focusWithoutKeyboard'
import { ModelMenus } from './ModelMenus'
import { chatTitle } from './ownChat'
import { chatPending, conversation } from './pageState'
import type { Surface } from './types'

function ChatImage({ file }: { file: File }) {
  const ref = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    const url = URL.createObjectURL(file)
    ref.current!.src = url
    return () => URL.revokeObjectURL(url)
  }, [file])
  return <img className="page-icon-image" alt="" ref={ref} />
}

interface Props extends Surface {
  input: RefObject<HTMLElement | null>
  docked: boolean
  /** Goes to the conversation. Only while an answer waits in it. */
  read?: () => void
  /** Only for an open floating chat, which can take more of the page. */
  size?: { large: boolean; toggle: () => void }
  expand: (value: boolean) => void
  onMenu: (open: boolean) => void
  close: () => void
}

/** The chat's icon and title, the page's other chats, the model that answers, and where the chat shows. */
export function ChatHeader(props: Props) {
  const { book, page, doc, options, input, docked, read, size, expand, onMenu, close } = props
  const { id } = doc
  const chat = conversation(page)
  const pending = chatPending(page)
  const icon = page.conversationId && page.icons[page.conversationId]
  const title = docked && !chat && !pending ? 'Chat' : chatTitle(page) || noteName(doc.path)
  const menu = {
    // The field is right below the floating title, and a list would cover it.
    side: docked ? ('bottom' as const) : ('top' as const),
    refocus: () => focusWithoutKeyboard(input.current),
    onOpenChange: onMenu,
  }
  const resize = size?.large ? 'Shrink chat' : 'Expand chat'
  return (
    <div className="ai-header">
      <IconPicker
        chat
        busy={page.loading}
        icon={typeof icon === 'string' ? icon : ''}
        image={icon instanceof File && <ChatImage file={icon} />}
        select={(value) => void book.chatIcon(id, value)}
        onOpenChange={onMenu}
      />
      {read ? (
        <button
          className="ai-menu-trigger"
          title="Show answer"
          // Once the conversation is open, the menu is here again. It opens with the press too.
          onMouseDown={(event) => {
            event.preventDefault()
            read()
          }}
        >
          <span className="ai-unread" role="img" aria-label="New answer" />
          <span>{title}</span>
        </button>
      ) : (
        <Popup
          {...menu}
          label="Chats of this note"
          align="start"
          trigger={
            <>
              <span>{title}</span>
              <ChevronDown size={13} />
            </>
          }
          onOpenChange={(show) => {
            onMenu(show)
            if (show) void book.refresh(id)
          }}
        >
          <Menu.Item
            disabled={!!pending}
            onClick={() => {
              book.selectChat(id)
              expand(false)
            }}
          >
            <MessageSquarePlus size={16} /> New chat
          </Menu.Item>
          {pending && <Menu.Item onClick={() => expand(true)}>Current chat</Menu.Item>}
          {page.conversations.map((item) => {
            const own = page.icons[item.id]
            return (
              <Menu.Item
                key={item.id}
                disabled={!!pending}
                onClick={() => {
                  if (chat !== item) book.selectChat(id, item.id)
                  expand(true)
                }}
              >
                {own instanceof File ? <ChatImage file={own} /> : own}
                <span>{item.title || titleOf(item.messages[0]?.text)}</span>
                {chat === item && <Check className="ml-auto" size={15} />}
              </Menu.Item>
            )
          })}
          {page.historyError && (
            <div className="ai-warning" role="alert">
              {page.historyError}
            </div>
          )}
        </Popup>
      )}
      <ModelMenus {...{ book, page, doc, options, menu }} />
      {size && (
        <button
          title={resize}
          aria-label={resize}
          onMouseDown={(event) => event.preventDefault()}
          onClick={size.toggle}
        >
          {size.large ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
        </button>
      )}
      <button
        title="Minimize chat"
        aria-label="Minimize chat"
        onClick={() => {
          options.setMinimized(true)
          close()
        }}
      >
        <Minus size={17} />
      </button>
      {docked ? (
        <button title="Close chat" aria-label="Close chat" onClick={close}>
          <X size={17} />
        </button>
      ) : (
        <button
          title="Open chat in right panel"
          aria-label="Open chat in right panel"
          onClick={() => {
            expand(false)
            options.showChat()
          }}
        >
          <PanelRight size={17} />
        </button>
      )}
    </div>
  )
}
