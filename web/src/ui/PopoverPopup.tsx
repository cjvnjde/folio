import type { Ref } from 'react'
import { Popover } from '@base-ui/react/popover'
import { BackCloses } from './BackCloses'

/** What opens from a button or at a place in the text and is more than a list of commands, which
    has MenuPopup. It belongs into a `Popover.Root`. */
export function PopoverPopup({
  children,
  label,
  className = '',
  layer = 'z-50',
  leavesBack,
  anchor,
  side,
  align = 'start',
  sideOffset = 5,
  alignOffset,
  collisionAvoidance,
  ...popup
}: {
  label?: string
  className?: string
  layer?: string
  /** Set while the back button of Android isn't for this one, but for what is below it. */
  leavesBack?: boolean
  ref?: Ref<HTMLDivElement>
} & Omit<Popover.Popup.Props, 'className' | 'aria-label'> &
  Pick<
    Popover.Positioner.Props,
    'anchor' | 'side' | 'align' | 'sideOffset' | 'alignOffset' | 'collisionAvoidance'
  >) {
  return (
    <Popover.Portal>
      <Popover.Positioner
        className={layer}
        collisionPadding={8}
        {...{ anchor, side, align, sideOffset, alignOffset, collisionAvoidance }}
      >
        <Popover.Popup className={className} aria-label={label} {...popup}>
          {children}
          {!leavesBack && <BackCloses />}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  )
}
