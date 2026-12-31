import { useState } from 'react'
import { Menu } from '@base-ui/react/menu'
import { ChevronDown, MessageSquarePlus, Pencil, Trash2 } from 'lucide-react'
import { ChatName } from '../../chats/ChatName'
import type { ApartChat } from '../../chats/useOwnChat'
import { Popup } from '../../ui/Popup'
import { chatActions } from './chatActions'
import { chatTitle, isNew } from '../state/ownChat'
import { allChats, conversation } from '../state/pageState'
import type { Surface } from '../state/types'

interface Props extends Surface {
  chat: ApartChat
  menu: { side: 'top' | 'bottom'; refocus: () => void; onOpenChange: (open: boolean) => void }
}

/** The name of a chat without a note, and behind it what can be done with it. */
export function ChatOptions({ book, page, doc, options, chat: apart, menu }: Props) {
  const [renaming, setRenaming] = useState(false)
  const { rename, remove } = chatActions({ book, doc, options })
  const title = chatTitle(page)
  const chat = allChats(page).find(({ id }) => id === page.conversationId)
  if (!title || !chat) return <span className="ai-title">{isNew(page, apart) && 'New chat'}</span>
  if (renaming)
    return (
      <ChatName
        title={title}
        save={(name) => rename(chat.id, name)}
        close={() => {
          setRenaming(false)
          menu.refocus()
        }}
      />
    )
  return (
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
      <Menu.Item onClick={apart.create}>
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
  )
}
