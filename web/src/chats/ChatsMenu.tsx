import { Menu } from '@base-ui/react/menu'
import { Check, FileText, ListFilter, MessageCircle, MessagesSquare } from 'lucide-react'
import type { ChatKind } from '../api'
import { MenuPopup, MenuRoot } from '../ui/MenuPopup'

const kinds = [
  { value: 'all', label: 'All chats', Icon: MessagesSquare },
  { value: 'own', label: 'Without a note', Icon: MessageCircle },
  { value: 'note', label: 'In notes', Icon: FileText },
] satisfies { value: ChatKind; label: string; Icon: unknown }[]

/** Which chats the sidebar lists. */
export function ChatsMenu({ kind, onKind }: { kind: ChatKind; onKind: (kind: ChatKind) => void }) {
  const chosen = kinds.find(({ value }) => value === kind)
  return (
    <MenuRoot>
      <Menu.Trigger
        className={kind === 'all' ? 'icon' : 'icon is-filtered'}
        title={`Filter · ${chosen?.label}`}
        aria-label={`Filter chats · ${chosen?.label}`}
      >
        <ListFilter size={16} />
      </Menu.Trigger>
      <MenuPopup label="Filter chats" align="end">
        <Menu.RadioGroup value={kind} onValueChange={onKind}>
          {kinds.map(({ value, label, Icon }) => (
            <Menu.RadioItem key={value} value={value} closeOnClick>
              <Icon size={16} /> {label}
              <Menu.RadioItemIndicator>
                <Check />
              </Menu.RadioItemIndicator>
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </MenuPopup>
    </MenuRoot>
  )
}
