import { ChevronDown } from 'lucide-react'
import type { ReactNode } from 'react'
import './toolbar.css'

// The buttons of the toolbars that float over what is open.

export function Tool({
  name,
  keys,
  icon,
  act,
  ...rest
}: {
  name: string
  /** The keys that do the same, as a person reads them. */
  keys?: string
  icon: ReactNode
  act: () => unknown
  className?: string
  disabled?: boolean
  pressed?: boolean
}) {
  const { pressed, ...others } = rest
  return (
    <button
      type="button"
      title={keys ? `${name} (${keys})` : name}
      aria-label={name}
      aria-pressed={pressed}
      onClick={() => void act()}
      {...others}
    >
      {icon}
    </button>
  )
}

/** Opens a shelf below the row, or closes it. */
export const ShelfButton = ({
  name,
  face,
  isOpen,
  disabled,
  toggle,
}: {
  name: string
  face?: ReactNode
  isOpen: boolean
  disabled?: boolean
  toggle: () => void
}) => (
  <button
    type="button"
    className={face ? 'edit-menu' : 'edit-menu is-narrow'}
    title={name}
    aria-label={name}
    aria-expanded={isOpen}
    disabled={disabled}
    onClick={toggle}
  >
    {face}
    <ChevronDown />
  </button>
)
