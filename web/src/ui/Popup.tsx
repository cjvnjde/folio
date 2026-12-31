import { useRef, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { Menu } from '@base-ui/react/menu'
import { MenuPopup, MenuRoot } from './MenuPopup'
import { useKeyboardOpen } from './typing'

/**
 * A button that opens a menu. The menu takes the focus, but not while a touch keyboard is
 * open: that would close, and everything above it would move.
 */
export function Popup({
  label,
  title = label,
  className,
  trigger,
  children,
  side,
  align = 'end',
  onOpenChange,
  refocus,
  actions,
  still,
}: {
  label: string
  title?: string
  className?: string
  trigger: ReactNode
  children: ReactNode
  side?: 'top' | 'bottom'
  align?: 'start' | 'end'
  onOpenChange?: (open: boolean) => void
  /** Takes the focus back once the menu has closed, unless it is somewhere else by then. */
  refocus?: () => void
  /** For closing it from outside. */
  actions?: RefObject<Menu.Root.Actions | null>
  /** Something is being written in the menu, so the mouse must not take the focus along. */
  still?: boolean
}) {
  const button = useRef<HTMLButtonElement>(null)
  const typing = useKeyboardOpen()
  // A press would take the focus out of the text.
  const press = (event: MouseEvent) => {
    if (typing) event.preventDefault()
  }
  function closed() {
    const focus = document.activeElement
    // A click can have put it into the note, or into the next menu.
    const left = !focus || focus === document.body || focus === button.current
    if (left || focus.closest('.ai-menu:not([data-open])')) refocus?.()
  }
  return (
    <MenuRoot
      // The highlight comes with the focus, and a tap counts as hovering too.
      highlightItemOnHover={!typing && !still}
      actionsRef={actions}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(open) => {
        if (!open) closed()
      }}
    >
      <Menu.Trigger
        ref={button}
        className={className ? `ai-menu-trigger ${className}` : 'ai-menu-trigger'}
        aria-label={label}
        title={title}
        onMouseDown={press}
      >
        {trigger}
      </Menu.Trigger>
      <MenuPopup
        layer="ai-menu-anchor"
        className="ai-menu"
        side={side}
        align={align}
        // A screen reader follows the focus, so only a touch leaves it where it is.
        initialFocus={(way) => way !== 'touch' || !typing}
        finalFocus={false}
        onMouseDown={press}
      >
        {children}
      </MenuPopup>
    </MenuRoot>
  )
}
