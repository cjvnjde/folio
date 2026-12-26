// How long the mouse has to rest before a preview shows.
const REST = 450
// A hand on the mouse is never quite still.
const STILL = 5

export interface Resting {
  /** What the mouse rests on, and where. */
  target: Element
  x: number
  y: number
}

/**
 * Shows a preview of what the mouse rests on. It is only for someone who stops to look, so
 * it goes away as soon as the mouse moves on, and with a key, a press or scrolling. The
 * signal tells `show` when that is, with the event as its reason if there is one.
 */
export function whileResting(
  host: HTMLElement,
  show: (at: Resting, signal: AbortSignal) => void,
  signal: AbortSignal,
) {
  let timer: number | undefined
  let shown: { at: Resting; ends: AbortController } | undefined
  const end = (event?: Event) => {
    clearTimeout(timer)
    shown?.ends.abort(event)
    shown = undefined
  }
  host.addEventListener(
    'pointermove',
    ({ pointerType, buttons, target, clientX: x, clientY: y }) => {
      if (shown && Math.hypot(x - shown.at.x, y - shown.at.y) <= STILL) return
      end()
      if (pointerType === 'touch' || buttons || !(target instanceof Element)) return
      const at = { target, x, y }
      timer = window.setTimeout(() => {
        shown = { at, ends: new AbortController() }
        show(at, shown.ends.signal)
      }, REST)
    },
    { signal },
  )
  host.addEventListener('pointerleave', end, { signal })
  for (const type of ['keydown', 'beforeinput', 'pointerdown', 'wheel', 'scroll'])
    document.addEventListener(type, end, { capture: true, passive: true, signal })
  window.addEventListener('blur', end, { signal })
  signal.addEventListener('abort', end, { once: true })
}
