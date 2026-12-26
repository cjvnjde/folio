import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject, type TouchEvent } from 'react'
import { Drawer } from '@base-ui/react/drawer'
import { growAtEnd } from './growAtEnd'
import { leavesEscape } from './leavesEscape'
import { useKeyboardOpen } from './typing'

// The share of the screen a sheet opens to. style.css has the rest of it.
const half = 0.68
const full = 1

type Touch = (event: TouchEvent<HTMLDivElement>) => void
type Touches = Partial<Record<'onTouchStart' | 'onTouchEnd' | 'onTouchCancel', Touch>>

/** Chat and comments are drawn into the sheet from elsewhere in the app, and
    React sends their touches there. So the workspace, which contains it all,
    listens for the sheet. */
export function useSheetTouches() {
  const sheet = useRef<Touches>({})
  const [workspace] = useState<Touches>(() => ({
    onTouchStart: (event) => sheet.current.onTouchStart?.(event),
    onTouchEnd: (event) => sheet.current.onTouchEnd?.(event),
    onTouchCancel: (event) => sheet.current.onTouchCancel?.(event),
  }))
  return { sheet, workspace }
}

/** Every panel of a small screen. It comes up from the bottom, follows the
    finger, and goes away when it is pulled down or fills the screen when it is pulled up. */
export function Sheet({
  open,
  label,
  className,
  host,
  container,
  touches,
  close,
  onClosed,
  children,
}: {
  open: boolean
  label: string
  className: string
  host: (element: HTMLElement | null) => void
  container: RefObject<HTMLElement | null>
  touches: RefObject<Touches>
  close: () => void
  onClosed: () => void
  children?: ReactNode
}) {
  const [size, setSize] = useState<number>(half)
  const [popup, setPopup] = useState<HTMLElement | null>(null)
  // The keyboard leaves too little room for less than all of it.
  const typing = useKeyboardOpen()
  useLayoutEffect(() => (popup?.isConnected ? growAtEnd(popup, () => setSize(full)) : undefined), [popup])
  useLayoutEffect(() => {
    if (!open) return
    // The note's caret would keep the keyboard, and Android draws it on top.
    const field = document.activeElement
    if (field instanceof HTMLElement && !field.closest('.sheet')) field.blur()
    getSelection()?.removeAllRanges()
  }, [open])
  return (
    <Drawer.Root
      open={open}
      modal={false}
      disablePointerDismissal
      snapPoints={[half, full]}
      snapToSequentialPoints
      snapPoint={typing ? full : size}
      onSnapPointChange={(point) => {
        if (typeof point !== 'number') return
        if (typing && point < full && document.activeElement instanceof HTMLElement)
          document.activeElement.blur()
        setSize(point)
      }}
      onOpenChange={(open, details) => leavesEscape(details) || open || close()}
      onOpenChangeComplete={(open) => {
        if (open) return
        setSize(half)
        onClosed()
      }}
    >
      <Drawer.Portal container={container}>
        <Drawer.Viewport
          className="sheet-area"
          render={({ onTouchStart, onTouchEnd, onTouchCancel, ...props }) => {
            touches.current = { onTouchStart, onTouchEnd, onTouchCancel }
            return <div {...props} />
          }}
        >
          <Drawer.Popup
            ref={setPopup}
            className={`context sheet ${className}`}
            aria-label={label}
            initialFocus={false}
            finalFocus={false}
            // Its content covers it, except for the dimmed page above.
            onClick={(event) => event.target === event.currentTarget && close()}
          >
            <Drawer.Content className="sheet-body" ref={host}>
              {children}
            </Drawer.Content>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  )
}
