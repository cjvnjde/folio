import { useRef, type ReactNode, type RefObject } from 'react'
import { ContextMenu } from '@base-ui/react/context-menu'
import { BackCloses } from './BackCloses'
import { ContextBackdrop } from './ContextBackdrop'
import { takeFocus } from './takeFocus'
import { shareTouch } from './typing'

/**
 * A list with one menu for all of its rows. It opens with a right click, a long press or
 * `menuKey`. The rows carry their ID as `data-entry` or `data-chat`.
 */
export function RowMenu({
  list,
  row,
  open,
  onOpen,
  onClose,
  label,
  items,
  actions,
  children,
  ...props
}: {
  list: RefObject<HTMLDivElement | null>
  row: 'entry' | 'chat'
  /** The ID of the row that has the menu, or ''. */
  open: string
  /** False when this row has no menu now. */
  onOpen: (id: string) => boolean
  onClose: () => void
  /** What the menu says about the row. */
  label?: string
  items: ReactNode
  /** For closing it from outside. */
  actions?: RefObject<ContextMenu.Root.Actions | null>
} & Pick<
  ContextMenu.Trigger.Props,
  'children' | 'className' | 'role' | 'aria-label' | 'aria-multiselectable'
>) {
  // The menu keeps its items while it closes, and when its row goes away.
  const shown = useRef({ label, items })
  if (items) shown.current = { label, items }
  const ownActions = useRef<ContextMenu.Root.Actions>(null)
  const menuActions = actions ?? ownActions
  return (
    <ContextMenu.Root
      actionsRef={menuActions}
      onOpenChange={(opens, details) => {
        if (!opens) {
          // What an item opens takes the focus after this, and gives it back to the row.
          if (details.reason === 'escape-key' || details.reason === 'item-press')
            takeFocus(list.current?.querySelector<HTMLElement>(`[data-${row}="${CSS.escape(open)}"]`))
          return onClose()
        }
        const { target } = details.event
        const element = target instanceof Element && target.closest<HTMLElement>(`[data-${row}]`)
        const id = element && element.dataset[row]
        if (!id || !onOpen(id)) return details.cancel()
        element.focus({ preventScroll: true })
      }}
    >
      <ContextMenu.Trigger ref={list} onTouchStart={shareTouch} {...props}>
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextBackdrop layer="z-100" actions={menuActions} />
        <ContextMenu.Positioner className="z-100" sideOffset={3}>
          <ContextMenu.Popup className="menu" aria-label={shown.current.label} finalFocus={false}>
            {shown.current.items}
            <BackCloses />
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}
