import { isStill, timing } from '../../ui/motion'
import './waiting.css'

// The places of what is still on its way. The styles have the same list.
const places = [
  ':is(.fr-body, .fr-media:not(.fr-file), .fr-projection, .fr-embed, .fr-inline):empty',
  ':is(.fr-body, .fr-media):has(> .fr-html-preview:not([style]))',
  '.fr-picture:has(> .fr-loading)',
  '.fr-whiteboard:empty:not(.is-empty)',
].join()

// Whether something in a block is still on its way.
const isWaiting = (block: Element) => !!block.querySelector(places)

const growing = new WeakSet<Element>()
/** Whether a block is on its way to another height, so that the one it has now says nothing. */
export const isGrowing = (block: Element) => growing.has(block)
/** The event of a block that got there. */
export const GROWN = 'folio-grown'

/**
 * Shows what a block waited for softly, if one could see that it did: it fades in, and the block
 * grows or shrinks to its height. What was there quickly just stands there.
 */
export function arriveSoftly(block: HTMLElement, signal: AbortSignal) {
  // The places that one sees, and how high the block was with them.
  const seen = new Set<Element>()
  let height = 0
  let growth: Animation | undefined
  let stop: (() => void) | undefined

  function changed() {
    const here = [...seen].filter((place) => !place.isConnected || !place.matches(places))
    if (!here.length) return
    for (const place of here) seen.delete(place)
    // The next thing that it waits for doesn't begin with nothing again.
    const more = isWaiting(block)
    block.classList.toggle('fr-late', more)
    if (!more) stop?.()
    if (isStill()) return
    for (const place of here)
      if (place.isConnected && !isWaiting(place))
        place.animate({ opacity: [0, 1] }, { ...timing, duration: 160 })
    grow()
  }

  function grow() {
    const before = growth ? block.offsetHeight : height
    growth?.cancel()
    const after = block.offsetHeight
    height = after
    const { top } = block.getBoundingClientRect()
    const page = block.closest('.cm-scroller')?.getBoundingClientRect().top ?? 0
    // Text that is being read below it stays where it is, and would only tremble.
    if (Math.abs(after - before) < 2 || top < page || top > window.innerHeight) return
    const size = (height: number) => ({ height: `${height}px`, overflow: 'clip' })
    growing.add(block)
    const animation = (growth = block.animate([size(before), size(after)], timing))
    animation.onfinish = animation.oncancel = () => {
      if (growth !== animation) return
      growth = undefined
      growing.delete(block)
      block.dispatchEvent(new Event(GROWN, { bubbles: true }))
    }
  }

  // Watches the block from when one sees that it waits until all of it is there.
  function start() {
    const sizes = new ResizeObserver(() => {
      if (!growing.has(block)) height = block.offsetHeight
    })
    const changes = new MutationObserver(changed)
    if (!growth) height = block.offsetHeight
    sizes.observe(block)
    changes.observe(block, { childList: true, subtree: true, attributeFilter: ['class', 'style'] })
    stop = () => {
      sizes.disconnect()
      changes.disconnect()
      stop = undefined
    }
  }
  block.addEventListener(
    'animationstart',
    ({ animationName, target }) => {
      if (animationName !== 'fr-wait') return
      if (!stop) start()
      seen.add(target as Element)
    },
    { signal },
  )
  signal.addEventListener('abort', () => stop?.(), { once: true })
}
