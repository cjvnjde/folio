// How long the mouse has to rest before a preview shows.
const REST = 450
// How long the mouse may take from an element to its preview.
const WAY = 220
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
 * signal tells `show` when that is, with the event as its reason.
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
    (event) => {
      const { pointerType, buttons, target, clientX: x, clientY: y } = event
      if (shown && Math.hypot(x - shown.at.x, y - shown.at.y) <= STILL) return
      end(event)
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

/** Leaves out the title of an element while a preview shows. The browser would put it over that. */
export function hideTitle(element: HTMLElement, shown: AbortSignal) {
  const { title } = element
  element.title = ''
  shown.addEventListener('abort', () => void (element.title = title), { once: true })
}

/**
 * Keeps a preview that can be scrolled, after the mouse has moved on from where it rested. It stays
 * while the mouse is on it, on what it belongs to, or on the way from one to the other. As always, it
 * goes away with a key, and with a press or scrolling anywhere else.
 */
export function whileOver(
  { preview, owner, moved }: { preview: Element; owner: Element; moved: Event },
  leave: () => void,
  signal: AbortSignal,
) {
  const ends = new AbortController()
  const until = { capture: true, passive: true, signal: ends.signal }
  let timer: number | undefined
  const stop = () => {
    clearTimeout(timer)
    ends.abort()
  }
  const end = () => {
    stop()
    leave()
  }
  const follow = ({ target }: Event) => {
    const on = target instanceof Node && (preview.contains(target) || owner.contains(target))
    if (on) {
      clearTimeout(timer)
      timer = undefined
    } else timer ??= window.setTimeout(end, WAY)
  }
  follow(moved)
  document.addEventListener('pointerover', follow, until)
  document.documentElement.addEventListener('pointerleave', follow, { signal: ends.signal })
  for (const type of ['keydown', 'beforeinput']) document.addEventListener(type, end, until)
  for (const type of ['pointerdown', 'wheel', 'scroll'])
    document.addEventListener(type, ({ target }) => preview.contains(target as Node) || end(), until)
  window.addEventListener('blur', end, { signal: ends.signal })
  signal.addEventListener('abort', stop, { once: true })
}
