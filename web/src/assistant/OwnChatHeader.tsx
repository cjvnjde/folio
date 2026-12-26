import { useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Menu } from '@base-ui/react/menu'
import { ChevronDown, MessageSquarePlus, Pencil, Trash2 } from 'lucide-react'
import { ChatName } from '../chats/ChatName'
import type { OwnChat } from '../chats/useOwnChat'
import { Popup } from '../ui/Popup'
import { chatActions } from './chatActions'
import { focusWithoutKeyboard } from './focusWithoutKeyboard'
import { ModelMenus } from './ModelMenus'
import { chatTitle, isNew } from './ownChat'
import { allChats, conversation } from './pageState'
import type { Surface } from './types'

interface Props extends Surface {
  own: OwnChat
  input: RefObject<HTMLElement | null>
  onMenu: (open: boolean) => void
}

/** The name of a chat without a note, what can be done with it, and the model that answers. */
export function OwnChatHeader({ book, page, doc, options, own, input, onMenu }: Props) {
  const [renaming, setRenaming] = useState(false)
  const { rename, remove } = chatActions({ book, doc, options })
  const title = chatTitle(page)
  const chat = allChats(page).find(({ id }) => id === page.conversationId)
  const menu = {
    side: 'bottom' as const,
    refocus: () => focusWithoutKeyboard(input.current),
    onOpenChange: onMenu,
  }
  if (!own.bar) return null
  return createPortal(
    <div className="ai-header">
      {!title || !chat ? (
        <span className="ai-title">{isNew(page, own) && 'New chat'}</span>
      ) : renaming ? (
        <ChatName
          title={title}
          save={(name) => rename(chat.id, name)}
          close={() => {
            setRenaming(false)
            menu.refocus()
          }}
        />
      ) : (
        <Popup
          {...menu}
          label="Chat options"
          title={title}
          align="start"
          // The field for the name has the focus then.
          refocus={() => renaming || menu.refocus()}
          trigger={
            <>
              <span>{title}</span>
              <ChevronDown size={13} />
            </>
          }
        >
          <Menu.Item onClick={own.create}>
            <MessageSquarePlus size={16} /> New chat
          </Menu.Item>
          <Menu.Separator />
          {/* The server knows it by the first answer. */}
          <Menu.Item disabled={!conversation(page)} onClick={() => setRenaming(true)}>
            <Pencil size={16} /> Rename
          </Menu.Item>
          <Menu.Item
            className="danger"
            onClick={() => {
              // The question gives the focus back to where it was, and the menu is gone then.
              menu.refocus()
              remove(chat)
            }}
          >
            <Trash2 size={16} /> Delete
          </Menu.Item>
        </Popup>
      )}
      <ModelMenus {...{ book, page, doc, options, menu }} />
    </div>,
    own.bar,
  )
}
