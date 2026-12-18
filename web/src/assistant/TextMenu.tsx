import { Menu } from '@base-ui/react/menu'
import {
  ChevronDown,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListChecks,
  ListOrdered,
  Quote,
  Type,
  type LucideIcon,
} from 'lucide-react'
import type { EditorHandle, Format } from '../types'
import { Popup } from './feedback'

const blocks: [Format, string, LucideIcon][] = [
  ['text', 'Text', Type],
  ['h1', 'Heading 1', Heading1],
  ['h2', 'Heading 2', Heading2],
  ['h3', 'Heading 3', Heading3],
  ['bullet', 'Bulleted list', List],
  ['number', 'Numbered list', ListOrdered],
  ['task', 'Task list', ListChecks],
  ['quote', 'Quote', Quote],
]

export function TextMenu({
  editor,
  compact,
  onOpenChange,
}: {
  editor: { current: Pick<EditorHandle, 'format'> | null }
  compact?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  return (
    <Popup
      label="Text type"
      onOpenChange={onOpenChange}
      trigger={
        compact ? (
          <Type size={17} />
        ) : (
          <>
            Text <ChevronDown size={13} />
          </>
        )
      }
      finalFocus={false}
    >
      {blocks.map(([kind, label, Icon]) => (
        <Menu.Item key={kind} onClick={() => editor.current?.format(kind)}>
          <Icon size={16} /> {label}
        </Menu.Item>
      ))}
    </Popup>
  )
}
