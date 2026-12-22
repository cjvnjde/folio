import { Menu } from '@base-ui/react/menu'
import type { ReactNode } from 'react'
import { BackCloses } from './BackCloses'

// The list of a menu that opens from a button.
export function MenuPopup({
  children,
  label,
  finalFocus,
  className = '',
  layer = 'z-50',
  ...place
}: {
  children: ReactNode
  label?: string
  finalFocus?: Menu.Popup.Props['finalFocus']
  className?: string
  layer?: string
} & Pick<Menu.Positioner.Props, 'anchor' | 'side' | 'align' | 'sideOffset' | 'alignOffset' | 'onKeyDown'>) {
  return (
    <Menu.Portal>
      <Menu.Positioner className={layer} sideOffset={5} {...place}>
        <Menu.Popup className={`menu ${className}`.trim()} aria-label={label} finalFocus={finalFocus}>
          {children}
          <BackCloses />
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  )
}
