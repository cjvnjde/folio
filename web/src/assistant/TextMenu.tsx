import { Menu } from '@base-ui/react/menu'
import { useState } from 'react'
import { Check, ChevronDown, Type } from 'lucide-react'
import { BlockIcon } from '../editor/BlockIcon'
import { textBlocks } from '../editor/blocks'
import type { EditorHandle } from '../editor/types'
import { Popup } from './feedback'

export function TextMenu({
  editor,
  compact,
  onOpenChange,
}: {
  editor: {
    current: (Pick<EditorHandle, 'format'> & Partial<Pick<EditorHandle, 'blockType' | 'focus'>>) | null
  }
  compact?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  // Read the selection's type when the menu renders and again when it opens.
  const [, refresh] = useState(0)
  const current = editor.current?.blockType?.()
  // Mixed or unlisted types show the plain text icon.
  const type = textBlocks.find(({ action }) => action === current)
  return (
    <Popup
      label={type ? `Text type: ${type.label}` : 'Text type'}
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
            <BlockIcon name={type?.icon ?? 'type'} size={16} /> <ChevronDown size={13} />
          </>
        )
      }
      finalFocus={false}
    >
      <Menu.RadioGroup value={current ?? null}>
        {textBlocks.map(({ action, label, icon }) => (
          <Menu.RadioItem
            key={action}
            value={action}
            closeOnClick
            // Picking the current type keeps it rather than toggling it off.
            onClick={() => action !== current && editor.current?.format(action)}
          >
            <BlockIcon name={icon} size={16} /> <span>{label}</span>
            <Menu.RadioItemIndicator className="ai-menu-check">
              <Check size={15} />
            </Menu.RadioItemIndicator>
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
    </Popup>
  )
}
