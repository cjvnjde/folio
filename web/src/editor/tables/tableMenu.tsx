import { Menu } from '@base-ui/react/menu'
import { useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { MenuPopup } from '../../ui/MenuPopup'
import { BlockIcon } from '../parts/BlockIcon'
import type { IconName } from '../parts/icons'
import type { Axis, Change } from './tableModel'

type Action = Change | 'fit'

function Items({
  axis,
  index,
  count,
  choose,
}: {
  axis: Axis
  index: number
  count: number
  choose: (action: Action) => void
}) {
  const column = axis === 'column'
  const first = useRef<HTMLElement>(null)
  useEffect(() => first.current?.focus({ preventScroll: true }), [])
  const item = (action: Action, label: string, name: IconName, disabled = false) => (
    <Menu.Item
      ref={action === 'before' ? first : undefined}
      className={action === 'delete' ? 'danger' : undefined}
      disabled={disabled}
      onClick={() => choose(action)}
    >
      <BlockIcon name={name} />
      {label}
    </Menu.Item>
  )
  return (
    <>
      {item('before', column ? 'Insert column left' : 'Insert row above', column ? 'columnLeft' : 'rowAbove')}
      {item(
        'after',
        column ? 'Insert column right' : 'Insert row below',
        column ? 'columnRight' : 'rowBelow',
      )}
      {item(
        'previous',
        column ? 'Move column left' : 'Move row up',
        column ? 'arrowLeft' : 'arrowUp',
        !index,
      )}
      {item(
        'next',
        column ? 'Move column right' : 'Move row down',
        column ? 'arrowRight' : 'arrowDown',
        index === count - 1,
      )}
      {column && (
        <>
          <Menu.Separator />
          {item('fit', 'Fit column to contents', 'fit')}
        </>
      )}
      <Menu.Separator />
      {item('delete', `Delete ${axis}`, 'trash', count === 1)}
    </>
  )
}

// Opens at a grip of the table and returns what closes it. `choose` runs without
// an action when the menu is dismissed.
export function tableMenu(
  anchor: HTMLElement,
  axis: Axis,
  index: number,
  count: number,
  choose: (action?: Action) => void,
) {
  const root = createRoot(document.createElement('div'))
  let open = true
  const ownGrip = (target: EventTarget | null) =>
    target instanceof Element &&
    !!target.closest('.fr-table-grip, .file-table-options') &&
    !!anchor.closest('table, [role="grid"]')?.contains(target)
  const render = () =>
    root.render(
      <Menu.Root
        open={open}
        modal={false}
        onOpenChange={(_, { event }) => {
          // A grip closes the menu or moves it when it is clicked.
          if (open && !ownGrip(event.target)) choose()
        }}
        onOpenChangeComplete={(shown) => {
          if (!shown) queueMicrotask(() => root.unmount())
        }}
      >
        <MenuPopup
          label={anchor.getAttribute('aria-label')!}
          anchor={anchor}
          finalFocus={false}
          onKeyDown={(event) => {
            // Without a trigger of its own the menu does not follow Tab.
            if (event.key !== 'Tab' || !open) return
            event.preventDefault()
            choose()
          }}
          {...(axis === 'column' ? { align: 'end' } : { side: 'right', align: 'start', alignOffset: -6 })}
        >
          <Items axis={axis} index={index} count={count} choose={choose} />
        </MenuPopup>
      </Menu.Root>,
    )
  anchor.setAttribute('aria-expanded', 'true')
  render()
  return () => {
    open = false
    anchor.setAttribute('aria-expanded', 'false')
    // A table that is drawn again takes the focus back only if nothing has it,
    // not even a menu that is still fading out.
    const active = document.activeElement
    if (active instanceof HTMLElement && active.closest('[role="menu"]')) active.blur()
    render()
  }
}
