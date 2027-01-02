import { Menu } from '@base-ui/react/menu'
import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { BlockIcon } from '../parts/BlockIcon'
import { alignBlocks } from './blocks'
import type { Alignment, EditorHandle } from '../types'
import type { AlignFormat } from '../typing/format'
import { MenuChoice } from '../../ui/MenuPopup'
import { Popup } from '../../ui/Popup'

const formatFor: Record<Alignment, AlignFormat> = {
  left: 'alignLeft',
  center: 'alignCenter',
  right: 'alignRight',
}

export function AlignMenu({
  editor,
  compact,
  onOpenChange,
}: {
  editor: {
    current: (Pick<EditorHandle, 'format'> & Partial<Pick<EditorHandle, 'alignment' | 'focus'>>) | null
  }
  compact?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  // Read the selection's alignment when the menu renders and again when it opens.
  const [, refresh] = useState(0)
  const align = editor.current?.alignment?.()
  const current = align ? formatFor[align] : null
  const active = alignBlocks.find(({ action }) => action === current)
  return (
    <Popup
      label={active ? `Alignment: ${active.label}` : 'Alignment'}
      align={compact ? 'end' : 'start'}
      onOpenChange={(open) => {
        if (open) refresh((n) => n + 1)
        onOpenChange?.(open)
      }}
      refocus={() => editor.current?.focus?.()}
      trigger={
        compact ? (
          <BlockIcon name={active?.icon ?? 'alignLeft'} size={17} />
        ) : (
          <>
            <BlockIcon name={active?.icon ?? 'alignLeft'} size={16} /> <ChevronDown size={13} />
          </>
        )
      }
    >
      <Menu.RadioGroup value={current}>
        {alignBlocks.map(({ action, label, icon }) => (
          <MenuChoice
            key={action}
            value={action}
            // Picking the current alignment keeps it rather than toggling it off.
            onClick={() => action !== current && editor.current?.format(action)}
          >
            <BlockIcon name={icon} size={16} /> <span>{label}</span>
          </MenuChoice>
        ))}
      </Menu.RadioGroup>
    </Popup>
  )
}
