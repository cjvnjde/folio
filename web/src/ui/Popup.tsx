import type { ReactNode, RefObject } from 'react'
import { Menu } from '@base-ui/react/menu'
import { MenuPopup } from './MenuPopup'

/** A button that opens a menu. */
export function Popup({
  label,
  title = label,
  trigger,
  children,
  align = 'end',
  onOpenChange,
  onClosed,
  finalFocus,
}: {
  label: string
  title?: string
  trigger: ReactNode
  children: ReactNode
  align?: 'start' | 'end'
  onOpenChange?: (open: boolean) => void
  /** Runs once the menu has closed and left the page. */
  onClosed?: () => void
  finalFocus?: RefObject<HTMLElement | null> | boolean
}) {
  return (
    <Menu.Root
      modal={false}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(open) => !open && onClosed?.()}
    >
      <Menu.Trigger className="ai-menu-trigger" aria-label={label} title={title}>
        {trigger}
      </Menu.Trigger>
      <MenuPopup layer="ai-menu-anchor" className="ai-menu" align={align} finalFocus={finalFocus}>
        {children}
      </MenuPopup>
    </Menu.Root>
  )
}
