import { Menu } from '@base-ui/react/menu'
import { useState } from 'react'
import {
  Check,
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
  editor: { current: (Pick<EditorHandle, 'format'> & Partial<Pick<EditorHandle, 'blockType'>>) | null }
  compact?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  // Read the selection's type when the menu renders and again when it opens.
  const [, refresh] = useState(0)
  const current = editor.current?.blockType?.()
  const known = editor.current?.blockType !== undefined
  const name = blocks.find(([kind]) => kind === current)?.[1]
  return (
    <Popup
      label={name ? `Text type: ${name}` : 'Text type'}
      onOpenChange={(open) => {
        if (open) refresh((n) => n + 1)
        onOpenChange?.(open)
      }}
      trigger={
        compact ? (
          <Type size={17} />
        ) : (
          <>
            {name ?? (known ? 'Mixed' : 'Text')} <ChevronDown size={13} />
          </>
        )
      }
      finalFocus={false}
    >
      <Menu.RadioGroup value={current ?? null}>
        {blocks.map(([kind, label, Icon]) => (
          <Menu.RadioItem
            key={kind}
            value={kind}
            closeOnClick
            // Picking the current type keeps it rather than toggling it off.
            onClick={() => kind !== current && editor.current?.format(kind)}
          >
            <Icon size={16} /> <span>{label}</span>
            <Menu.RadioItemIndicator className="ai-menu-check">
              <Check size={15} />
            </Menu.RadioItemIndicator>
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
    </Popup>
  )
}
