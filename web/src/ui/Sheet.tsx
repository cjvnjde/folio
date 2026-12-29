import {
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { Drawer } from '@base-ui/react/drawer'
import { growAtEnd } from './growAtEnd'
import { leavesEscape } from './leavesEscape'
import { useKeyboardOpen } from './typing'

// The share of the screen a sheet opens to. style.css has the rest of it.
const half = 0.68
const full = 1

type Drag = Pick<
  HTMLAttributes<HTMLDivElement>,
  | 'onTouchStart'
  | 'onTouchEnd'
  | 'onTouchCancel'
  | 'onPointerDown'
  | 'onPointerMove'
  | 'onPointerUp'
  | 'onPointerCancel'
>

/** Whether this is the press of a mouse that pulls the sheet. It does so at the top of every
    panel, beside the buttons. Below, it selects text. */
export function pullsSheet({ target, pointerType }: { target: EventTarget | null; pointerType?: string }) {
  if (!(target instanceof Element) || target.closest('button, input')) return false
  const sheet = target.closest('.sheet-grip, .review-header, .ai-header')?.closest('.sheet')
  // A tap ends with a mousedown as well, but then it pulls nothing any more.
  return !!sheet && (pointerType === 'mouse' || (!pointerType && sheet.hasAttribute('data-swiping')))
}

// Fingers and pens send touches as well.
const byMouse = (event: PointerEvent) => event.pointerType === 'mouse'

/** Chat and comments are drawn into the sheet from elsewhere in the app, and
    React sends their events there. So the workspace, which contains it all,
    listens for the sheet. */
export function useSheetDrag() {
  const sheet = useRef<Drag>({})
  const [workspace] = useState<HTMLAttributes<HTMLDivElement>>(() => ({
    onTouchStart: (event) => sheet.current.onTouchStart?.(event),
    onTouchEnd: (event) => sheet.current.onTouchEnd?.(event),
    onTouchCancel: (event) => sheet.current.onTouchCancel?.(event),
    onPointerDown: (event) => pullsSheet(event) && sheet.current.onPointerDown?.(event),
    onPointerMove: (event) => byMouse(event) && sheet.current.onPointerMove?.(event),
    onPointerUp: (event) => byMouse(event) && sheet.current.onPointerUp?.(event),
    onPointerCancel: (event) => byMouse(event) && sheet.current.onPointerCancel?.(event),
    // Like a swipe, it leaves the focus where someone writes.
    onMouseDown: (event) => pullsSheet(event) && event.preventDefault(),
  }))
  return { sheet, workspace }
}

/** Every panel of a small screen. It comes up from the bottom, follows the
    finger or the mouse, and goes away when it is pulled down or fills the screen when it is
    pulled up. */
export function Sheet({
  open,
  label,
  className,
  host,
  container,
  drag,
  close,
  onClosed,
  children,
}: {
  open: boolean
  label: string
  className: string
  host: (element: HTMLElement | null) => void
  container: RefObject<HTMLElement | null>
  drag: RefObject<Drag>
  close: () => void
  onClosed: () => void
  children?: ReactNode
}) {
  const [size, setSize] = useState<number>(half)
  const [popup, setPopup] = useState<HTMLElement | null>(null)
  // Whether it has come up, and from then on only changes its size.
  const [up, setUp] = useState(false)
  if (up && !open) setUp(false)
  // The keyboard leaves too little room for less than all of it.
  const typing = useKeyboardOpen()
  const shown = typing ? full : size
  const resize = `${shown === full ? 'Shrink' : 'Expand'} ${label.toLowerCase()}`
  const toggle = () => change(shown === full ? half : full)
  // Where a press on the bar began, until it pulls the sheet.
  const pressed = useRef<number>(undefined)
  const pulled = (y: number) => pressed.current === undefined || Math.abs(y - pressed.current) > 5
  function change(point: number) {
    if (typing && point < full && document.activeElement instanceof HTMLElement) document.activeElement.blur()
    setSize(point)
  }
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
      snapPoint={shown}
      onSnapPointChange={(point) => {
        if (typeof point === 'number') change(point)
      }}
      onOpenChange={(open, details) => leavesEscape(details) || open || close()}
      onOpenChangeComplete={(open) => {
        if (open) return setUp(true)
        setSize(half)
        onClosed()
      }}
    >
      <Drawer.Portal container={container}>
        <Drawer.Viewport
          className="sheet-area"
          render={({
            onTouchStart,
            onTouchEnd,
            onTouchCancel,
            onPointerDown,
            onPointerMove,
            onPointerUp,
            onPointerCancel,
            ...props
          }) => {
            drag.current = {
              onTouchStart,
              onTouchEnd,
              onTouchCancel,
              onPointerDown,
              onPointerMove,
              onPointerUp,
              onPointerCancel,
            }
            return <div {...props} />
          }}
        >
          <Drawer.Popup
            ref={setPopup}
            className={`context sheet ${up ? 'is-up ' : ''}${className}`}
            aria-label={label}
            // A press of the mouse on the bar ends here, because the sheet follows the mouse.
            onClick={({ clientY }) => {
              if (!pulled(clientY)) toggle()
              pressed.current = undefined
            }}
            initialFocus={false}
            finalFocus={false}
          >
            {/* The dimmed page above. Of its own, because a mouse that has pulled the
                sheet clicks on the popup when it lets go. */}
            <div className="sheet-dim" onClick={close} />
            {/* No Drawer.Content: a mouse could pull nothing in it. */}
            <div className="sheet-body" ref={host}>
              {/* Not a button itself: a mouse could not pull that. The one in it is for keys and
                  screen readers. */}
              <div
                className="sheet-grip"
                title={resize}
                onPointerDown={({ clientY }) => {
                  pressed.current = clientY
                }}
                onPointerUp={({ clientY }) => {
                  // No click follows when a finger has pulled the sheet.
                  if (pulled(clientY)) pressed.current = undefined
                }}
                // The focus stays, or the keyboard would close and change the size first.
                onMouseDown={(event) => event.preventDefault()}
              >
                <button aria-label={resize} onClick={toggle} />
              </div>
              {children}
            </div>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  )
}
