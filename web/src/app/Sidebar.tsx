import type { ReactNode } from 'react'
import { Drawer } from '@base-ui/react/drawer'
import { PanelResize } from './PanelResize'
import { defaultTreeWidth } from './preferences'

/** Where the file tree is: beside the page, or in the drawer of a small screen. */
export function Sidebar({
  small,
  open,
  width,
  onResize,
  children,
}: {
  small: boolean
  open: boolean
  width: number
  onResize: (width: number) => void
  children: ReactNode
}) {
  if (small)
    return (
      <Drawer.Portal keepMounted>
        <Drawer.Backdrop className="veil" />
        <Drawer.Viewport className="drawer">
          {/* Its focus would bring back the keyboard of a phone. */}
          <Drawer.Popup
            className="navigation"
            aria-label="Sidebar"
            finalFocus={(type) => type === 'keyboard'}
          >
            <Drawer.Content className="drawer-content">{children}</Drawer.Content>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    )
  return (
    <aside className="navigation" inert={!open}>
      {children}
      <PanelResize
        label="sidebar"
        edge="right"
        width={width}
        fallback={defaultTreeWidth}
        min={200}
        max={420}
        variable="--sidebar"
        save={(width) => onResize(width ?? defaultTreeWidth)}
      />
    </aside>
  )
}
