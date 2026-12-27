import { wheelZoom } from '../whiteboard/whiteboardView'

/** A place on the page. */
export type Place = Pick<MouseEvent, 'clientX' | 'clientY'>

interface Zoomed {
  /** Makes it so many times larger around a place. */
  zoomBy: (factor: number, at: Place) => boolean
  /** Shows what is so many pixels further to the right and the bottom. */
  moveBy: (x: number, y: number) => boolean
  /** Two fingers are down. What the first one has begun is no longer meant. */
  begin: () => boolean
}
// Only Safari has it.
type GestureEvent = UIEvent & Place & { scale: number }

/**
 * Zooms and moves with the wheel, a trackpad or two fingers. Each function tells whether it did
 * something. If it did not, the page gets the event.
 */
export function followGestures(element: HTMLElement, on: Zoomed, signal: AbortSignal) {
  element.addEventListener(
    'wheel',
    (event) => {
      const { ctrlKey, metaKey, shiftKey, deltaMode } = event
      const lines = deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
      const x = event.deltaX * lines
      const y = event.deltaY * lines
      let done: boolean
      // A pinch on a trackpad comes with Ctrl.
      if (ctrlKey || metaKey) done = on.zoomBy(wheelZoom(y), event)
      // With Shift it goes sideways. Not every browser and device turns the wheel for that.
      else if (shiftKey) done = on.moveBy(Math.abs(x) > Math.abs(y) ? x : y, 0)
      else done = on.moveBy(x, y)
      if (done) event.preventDefault()
    },
    { passive: false, signal },
  )

  let last: (Place & { apart: number }) | undefined
  const early = { capture: true, passive: false, signal }
  const fingers = ({ touches }: TouchEvent) =>
    [...touches].filter(({ target }) => element.contains(target as Node))
  const middle = ([a, b]: Touch[]) => ({
    clientX: (a.clientX + b.clientX) / 2,
    clientY: (a.clientY + b.clientY) / 2,
    apart: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
  })
  // The canvas doesn't see the two fingers.
  const keep = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
  }
  element.addEventListener(
    'touchstart',
    (event) => {
      const down = fingers(event)
      if (down.length < 2 || (!last && !on.begin())) return
      last = middle(down)
      keep(event)
    },
    early,
  )
  element.addEventListener(
    'touchmove',
    (event) => {
      if (!last) return
      keep(event)
      const down = fingers(event)
      // The finger that is left over does nothing.
      if (down.length < 2) return
      const next = middle(down)
      on.moveBy(last.clientX - next.clientX, last.clientY - next.clientY)
      on.zoomBy(next.apart / last.apart, next)
      last = next
    },
    early,
  )
  for (const type of ['touchend', 'touchcancel'] as const)
    element.addEventListener(type, (event) => fingers(event).length || (last = undefined), { signal })
  for (const type of ['pointermove', 'pointerup'] as const)
    element.addEventListener(type, (event) => last && event.stopPropagation(), { capture: true, signal })

  // Safari has events of its own for a trackpad. An iPhone sends them too, beside those above.
  let scale = 1
  element.addEventListener(
    'gesturestart',
    (event) => {
      scale = 1
      event.preventDefault()
    },
    { signal },
  )
  element.addEventListener(
    'gesturechange',
    (event) => {
      const gesture = event as GestureEvent
      event.preventDefault()
      if (!last) on.zoomBy(gesture.scale / scale, gesture)
      scale = gesture.scale
    },
    { signal },
  )
}
