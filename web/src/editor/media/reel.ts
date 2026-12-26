import { iconButton } from '../parts/blockTools'

// The arrows at the sides of a gallery, in a note and in the preview.
export function arrows(move: (forward: boolean) => void) {
  const previous = iconButton('Previous picture', 'chevronLeft', () => move(false))
  const next = iconButton('Next picture', 'chevronRight', () => move(true))
  previous.className = 'fr-arrow fr-previous'
  next.className = 'fr-arrow fr-next'
  return { previous, next }
}

// How far to scroll from `at` so that the next picture that way comes to the
// front. Each stop is the place of one picture.
export function nextStop(stops: number[], at: number, forward: boolean) {
  const near = 4
  return forward ? stops.find((stop) => stop > at + near) : stops.findLast((stop) => stop < at - near)
}

// Put arrows at the sides of a strip of pictures. Each shows only while there
// is more to see on its side.
export function reel(strip: HTMLElement) {
  const host = document.createElement('span')
  host.className = 'fr-reel'
  // Several quick clicks count from where the last one goes to.
  let goal: number | null = null
  const { previous, next } = arrows((forward) => {
    const slots = [...strip.children] as HTMLElement[]
    const stops = slots.map((slot) => slot.offsetLeft - slots[0].offsetLeft)
    const last = strip.scrollWidth - strip.clientWidth
    goal = Math.min(last, nextStop(stops, goal ?? strip.scrollLeft, forward) ?? (forward ? last : 0))
    strip.scrollTo({ left: goal })
  })
  const update = () => {
    const { scrollLeft, scrollWidth, clientWidth } = strip
    previous.hidden = scrollLeft < 2
    // Past the last picture there is only the page's margin.
    const margin = parseFloat(getComputedStyle(strip).paddingRight) || 0
    next.hidden = scrollLeft > scrollWidth - clientWidth - margin - 2
  }
  strip.addEventListener('scroll', update, { passive: true })
  for (const type of ['scrollend', 'wheel', 'pointerdown'])
    strip.addEventListener(type, () => (goal = null), { passive: true })
  // Pictures make room as they arrive.
  const resize = new ResizeObserver(update)
  for (const element of [strip, ...strip.children]) resize.observe(element)
  update()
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
