import { useState, type ReactNode } from 'react'
import { Menu } from '@base-ui/react/menu'
import { ChevronDown, Pencil, Trash2 } from 'lucide-react'
import { renameChat } from '../api'
import { ChatName } from '../chats/ChatName'
import { errorMessage } from '../lib/errors'
import { Popup } from '../ui/Popup'
import { chatPending, conversation } from './pageState'
import type { Surface } from './types'

interface Props extends Surface {
  title: string
  /** What the menu is called, and the hint of its button. */
  label: string
  hint?: string
  menu: { side: 'top' | 'bottom'; refocus: () => void; onOpenChange: (open: boolean) => void }
  /** What the menu has above the actions for this chat. */
  children: ReactNode
}

/** The name of the open chat. The menu behind it renames and deletes it, wherever it shows. */
export function ChatTitle({ book, page, doc, options, title, label, hint, menu, children }: Props) {
  const [renaming, rename] = useState(false)
  const chat = conversation(page)
  const started = chat?.messages[0] ?? chatPending(page)?.user
  const id = page.conversationId
  async function save(name: string) {
    try {
      await renameChat(id!, name)
      book.named(doc.id, id!, name)
    } catch (error) {
      options.onError(errorMessage(error))
      throw error
    }
  }
  if (renaming)
    return (
      <ChatName
        title={title}
        save={save}
        close={() => {
          rename(false)
          menu.refocus()
        }}
      />
    )
  return (
    <Popup
      {...menu}
      label={label}
      title={hint}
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
      {children}
      {started && id && (
        <>
          <Menu.Separator />
          {/* The server knows it by the first answer. */}
          <Menu.Item disabled={!chat} onClick={() => rename(true)}>
            <Pencil size={16} /> Rename
          </Menu.Item>
          <Menu.Item
            className="danger"
            onClick={() =>
              options.removeChat({ id, title, at: started.at, documentId: doc.path ? doc.id : undefined })
            }
          >
            <Trash2 size={16} /> Delete
          </Menu.Item>
        </>
      )}
    </Popup>
  )
}
