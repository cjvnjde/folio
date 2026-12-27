import { Menu } from '@base-ui/react/menu'
import { Check } from 'lucide-react'
import type { ReactNode } from 'react'
import { BackCloses } from './BackCloses'

/** A menu that opens from a button. Unlike the one of Base UI, it leaves the page as it is:
    that can still be scrolled, and a click there does what it always does. */
export const MenuRoot = (props: Omit<Menu.Root.Props, 'modal'>) => <Menu.Root modal={false} {...props} />

/** One of the choices in a `Menu.RadioGroup`. It closes the menu, and the current one has a mark. */
export const MenuChoice = ({ children, ...item }: Menu.RadioItem.Props) => (
  <Menu.RadioItem closeOnClick {...item}>
    {children}
    <Menu.RadioItemIndicator>
      <Check />
    </Menu.RadioItemIndicator>
  </Menu.RadioItem>
)

// The list of a menu.
export function MenuPopup({
  children,
  label,
  initialFocus,
  finalFocus,
  className = '',
  layer = 'z-50',
  ...place
}: {
  children: ReactNode
  label?: string
  /** Whether the menu takes the focus when it opens, by the way it was opened, such as `touch`. */
  initialFocus?: (way: string) => boolean
  finalFocus?: Menu.Popup.Props['finalFocus']
  className?: string
  layer?: string
} & Pick<
  Menu.Positioner.Props,
  'anchor' | 'side' | 'align' | 'sideOffset' | 'alignOffset' | 'onKeyDown' | 'onMouseDown'
>) {
  return (
    <Menu.Portal>
      <Menu.Positioner className={layer} sideOffset={5} {...place}>
        <Menu.Popup
          className={`menu ${className}`.trim()}
          aria-label={label}
          finalFocus={finalFocus}
          // Base UI has this for every popup, but leaves it out of the types of a menu.
          {...{ initialFocus }}
        >
          {children}
          <BackCloses />
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  )
}
