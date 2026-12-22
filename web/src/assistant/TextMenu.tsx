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

export const textBlocks: [Format, string, LucideIcon][] = [
  ['text', 'Text', Type],
  ['h1', 'Heading 1', Heading1],
  ['h2', 'Heading 2', Heading2],
  ['h3', 'Heading 3', Heading3],
  ['bullet', 'Bulleted list', List],
  ['number', 'Numbered list', ListOrdered],
  ['task', 'Checklist', ListChecks],
  ['quote', 'Quote', Quote],
]

export function TextMenu({
  editor,
  compact,
  onOpenChange,
}: {
  editor: { current: (Pick<EditorHandle, 'format'> & Partial<Pick<EditorHandle, 'blockType' | 'focus'>>) | null }
  compact?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  // Read the selection's type when the menu renders and again when it opens.
  const [, refresh] = useState(0)
  const current = editor.current?.blockType?.()
  // Mixed or unlisted types show the plain text icon.
  const [, name, Current] = textBlocks.find(([kind]) => kind === current) ?? [null, null, Type]
  return (
    <Popup
      label={name ? `Text type: ${name}` : 'Text type'}
      align={compact ? 'end' : 'start'}
      onOpenChange={(open) => {
        if (open) refresh((n) => n + 1)
        onOpenChange?.(open)
      }}
      // Escape would leave the keyboard with the page. Hand it back to the text,
      // unless a click has already put it somewhere.
      onClosed={() => {
        const active = document.activeElement
        if (!active || active === document.body || active.closest('.ai-menu')) editor.current?.focus?.()
      }}
      trigger={
        compact ? (
          <Type size={17} />
        ) : (
          <>
            <Current size={16} /> <ChevronDown size={13} />
          </>
        )
      }
      finalFocus={false}
    >
      <Menu.RadioGroup value={current ?? null}>
        {textBlocks.map(([kind, label, Icon]) => (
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
