import { iconButton } from '../parts/blockTools'

// The arrows at the sides of a gallery, in a note and in the preview.
export function arrows(move: (forward: boolean) => void) {
  const previous = iconButton('Previous picture', 'chevronLeft', () => move(false))
  const next = iconButton('Next picture', 'chevronRight', () => move(true))
  previous.className = 'fr-arrow fr-previous'
  next.className = 'fr-arrow fr-next'
  return { previous, next }
}

// How far to scroll from `at` so that the next item that way comes to the
// front. Each stop is the place of one item.
export function nextStop(stops: number[], at: number, forward: boolean) {
  const near = 4
  return forward ? stops.find((stop) => stop > at + near) : stops.findLast((stop) => stop < at - near)
}

export interface ReelEdges {
  before: boolean
  after: boolean
}

// Watch a sideways strip so arrows know when there is more on either side, and
// step it from one item to the next.
export function scrollReel(strip: HTMLElement, onEdge: (edges: ReelEdges) => void) {
  // Several quick clicks count from where the last one goes to.
  let goal: number | null = null
  const update = () => {
    const { scrollLeft, scrollWidth, clientWidth } = strip
    // Past the last item there is only the page's margin.
    const margin = parseFloat(getComputedStyle(strip).paddingRight) || 0
    onEdge({
      before: scrollLeft >= 2,
      after: scrollLeft <= scrollWidth - clientWidth - margin - 2,
    })
  }
  const step = (forward: boolean) => {
    const slots = [...strip.children] as HTMLElement[]
    if (!slots.length) return
    const stops = slots.map((slot) => slot.offsetLeft - slots[0].offsetLeft)
    const last = strip.scrollWidth - strip.clientWidth
    goal = Math.min(last, nextStop(stops, goal ?? strip.scrollLeft, forward) ?? (forward ? last : 0))
    strip.scrollTo({ left: goal })
  }
  const clear = () => (goal = null)
  strip.addEventListener('scroll', update, { passive: true })
  for (const type of ['scrollend', 'wheel', 'pointerdown'])
    strip.addEventListener(type, clear, { passive: true })
  // Items make room as they arrive.
  const resize = new ResizeObserver(update)
  for (const element of [strip, ...strip.children]) resize.observe(element)
  update()
  return {
    step,
    stop() {
      resize.disconnect()
      strip.removeEventListener('scroll', update)
      for (const type of ['scrollend', 'wheel', 'pointerdown']) strip.removeEventListener(type, clear)
    },
  }
}

// Put arrows at the sides of a strip of pictures. Each shows only while there
// is more to see on its side.
export function reel(strip: HTMLElement) {
  const host = document.createElement('span')
  host.className = 'fr-reel'
  const { previous, next } = arrows((forward) => control.step(forward))
  const control = scrollReel(strip, ({ before, after }) => {
    previous.hidden = !before
    next.hidden = !after
  })
  host.append(strip, previous, next)
  return host
}

// Scroll a gallery just enough to show all of one picture, clear of the page's
// margin.
export function showPicture(slot: HTMLElement) {
  const strip = slot.closest('.fr-strip')
  if (!strip) return
  const room = parseFloat(getComputedStyle(strip).paddingRight) || 0
  const box = strip.getBoundingClientRect(),
    { left, right } = slot.getBoundingClientRect()
  const before = left - box.left - room,
    after = right - box.right + room
  if (before < 0) strip.scrollBy({ left: before })
  else if (after > 0) strip.scrollBy({ left: Math.min(after, before) })
}
