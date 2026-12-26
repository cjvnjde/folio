import type { RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Menu } from '@base-ui/react/menu'
import { MessageSquarePlus } from 'lucide-react'
import type { OwnChat } from '../chats/useOwnChat'
import { ChatTitle } from './ChatTitle'
import { focusWithoutKeyboard } from './focusWithoutKeyboard'
import { ModelMenus } from './ModelMenus'
import { chatTitle, isNew } from './ownChat'
import type { Surface } from './types'

interface Props extends Surface {
  own: OwnChat
  input: RefObject<HTMLElement | null>
  onMenu: (open: boolean) => void
}

/** The name of a chat without a note, what can be done with it, and the model that answers. */
export function OwnChatHeader({ book, page, doc, options, own, input, onMenu }: Props) {
  const title = chatTitle(page)
  const menu = {
    side: 'bottom' as const,
    refocus: () => focusWithoutKeyboard(input.current),
    onOpenChange: onMenu,
  }
  if (!own.bar) return null
  return createPortal(
    <div className="ai-header">
      {title ? (
        <ChatTitle {...{ book, page, doc, options, title, menu }} label="Chat options" hint={title}>
          <Menu.Item onClick={own.create}>
            <MessageSquarePlus size={16} /> New chat
          </Menu.Item>
        </ChatTitle>
      ) : (
        <span className="ai-title">{isNew(page, own) && 'New chat'}</span>
      )}
      <ModelMenus {...{ book, page, doc, options, menu }} />
    </div>,
    own.bar,
  )
}
