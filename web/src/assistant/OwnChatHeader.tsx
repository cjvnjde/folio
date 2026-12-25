import { useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Menu } from '@base-ui/react/menu'
import { ChevronDown, Maximize2, MessageSquarePlus, PanelRight, Pencil, Trash2, X } from 'lucide-react'
import { renameChat } from '../api'
import { ChatName } from '../chats/ChatName'
import { errorMessage } from '../lib/errors'
import { Popup } from '../ui/Popup'
import { focusWithoutKeyboard } from './focusWithoutKeyboard'
import { ModelMenus } from './ModelMenus'
import { chatTitle } from './ownChat'
import { chatPending, conversation } from './pageState'
import type { OwnChat, Surface } from './types'

interface Props extends Surface {
  own: OwnChat
  input: RefObject<HTMLElement | null>
  onMenu: (open: boolean) => void
}

/** The name of a chat without a note, what can be done with it, and the model that answers. */
export function OwnChatHeader({ book, page, doc, options, own, input, onMenu }: Props) {
  const [renaming, rename] = useState(false)
  const chat = conversation(page)
  const started = chat?.messages[0] ?? chatPending(page)?.user
  const title = chatTitle(page) || 'New chat'
  const back = () => focusWithoutKeyboard(input.current)
  const menu = { side: 'bottom' as const, refocus: back, onOpenChange: onMenu }
  async function save(name: string) {
    try {
      await renameChat(own.id, name)
      book.named(doc.id, own.id, name)
    } catch (error) {
      options.onError(errorMessage(error))
      throw error
    }
  }
  const place = own.docked ? 'Open chat as a page' : 'Open chat in right panel'
  const header = (
    <div className={`ai-header is-own${own.docked ? '' : ' is-bar'}`}>
      {renaming ? (
        <ChatName
          title={title}
          save={save}
          close={() => {
            rename(false)
            back()
          }}
        />
      ) : started ? (
        <Popup
          {...menu}
          label="Chat options"
          title={title}
          align="start"
          // The field for the name has the focus then.
          refocus={() => renaming || back()}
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
          {/* The server knows it by the first answer. */}
          <Menu.Item disabled={!chat} onClick={() => rename(true)}>
            <Pencil size={16} /> Rename
          </Menu.Item>
          <Menu.Item onClick={() => own.remove({ id: own.id, title, at: started.at })}>
            <Trash2 size={16} /> Delete
          </Menu.Item>
        </Popup>
      ) : (
        <span className="ai-title">{title}</span>
      )}
      <ModelMenus {...{ book, page, doc, options, menu }} />
      {own.move && (
        <button title={place} aria-label={place} onClick={own.move}>
          {own.docked ? <Maximize2 size={17} /> : <PanelRight size={17} />}
        </button>
      )}
      {own.docked && (
        <button title="Close chat" aria-label="Close chat" onClick={own.close}>
          <X size={17} />
        </button>
      )}
    </div>
  )
  if (own.docked) return header
  return own.bar && createPortal(header, own.bar)
}
