import { isStill, timing } from '../../ui/motion'
import './flight.css'

// A picture or a diagram that is open for editing can cover the page. It comes from its place
// in the note and goes back there in one movement, while the page fades behind it.

/** Where a part has to go so that what it shows at one place is at another one. */
function moved(part: Element, from: DOMRect, to: DOMRect) {
  const { left, top } = part.getBoundingClientRect()
  const scale = to.width / from.width
  const x = to.left + to.width / 2 - left - scale * (from.left + from.width / 2 - left)
  const y = to.top + to.height / 2 - top - scale * (from.top + from.height / 2 - top)
  return { transformOrigin: '0 0', translate: `${x}px ${y}px`, scale: String(scale) }
}
const inPlace = { transformOrigin: '0 0', translate: '0px 0px', scale: '1' }

/** Lets a part come from where what it shows was before. That is at `to` now. */
export function travel(part: HTMLElement, from: DOMRect, to: DOMRect, area = part.parentElement!) {
  if (isStill()) return
  // It can start outside of a page that doesn't scroll, which would show a scroll bar.
  if (area.scrollHeight <= area.clientHeight && area.scrollWidth <= area.clientWidth)
    area.animate({ overflow: ['hidden', 'hidden'] }, timing)
  part.animate([moved(part, to, from), inPlace], timing)
}

/**
 * Lets what covers the page appear. The part of it that shows the picture, which is at `to`
 * now, comes from the place that the picture had.
 */
export function comeFrom(cover: HTMLElement, part: HTMLElement, from: DOMRect | undefined, to: DOMRect) {
  if (isStill()) return
  cover.animate({ backgroundColor: 'transparent', offset: 0 }, timing)
  if (!from?.width || !to.width) return void part.animate({ opacity: 0, offset: 0 }, timing)
  travel(part, from, to)
}

/**
 * Takes a picture of what covers the page, before that is closed or goes back into the note.
 * The result lets this picture go from one place to another and away. The `place` in the note
 * stays empty until it arrives. Without a place to go to, it only fades.
 */
export function leaving(cover: HTMLElement, part: HTMLElement) {
  const page = cover.parentElement
  if (isStill() || !page) return () => {}
  const inside = [...cover.querySelectorAll('*')]
  const still = cover.cloneNode(true) as HTMLElement
  const copies = [...still.querySelectorAll('*')]
  still.inert = true
  still.ariaHidden = 'true'
  still.classList.add('is-still')
  const scrolled: (() => void)[] = []
  inside.forEach((one, index) => {
    const copy = copies[index]
    // A copy has neither what is drawn on a canvas nor how far something is scrolled.
    if (one instanceof HTMLCanvasElement && one.width && one.height)
      (copy as HTMLCanvasElement).getContext('2d')!.drawImage(one, 0, 0)
    const { scrollLeft, scrollTop } = one
    if (scrollLeft || scrollTop) scrolled.push(() => copy.scrollTo(scrollLeft, scrollTop))
  })
  const goes = copies[inside.indexOf(part)]
  return (from: DOMRect | undefined, to: DOMRect | undefined, place?: Element | null) => {
    page.append(still)
    for (const scroll of scrolled) scroll()
    const away = { ...timing, fill: 'forwards' } as const
    const { top, bottom } = page.getBoundingClientRect()
    let flight: Animation | undefined
    if (from?.width && to?.width && to.bottom > top && to.top < bottom) {
      goes.animate([inPlace, moved(goes, from, to)], away)
      flight = still.animate({ backgroundColor: 'transparent', offset: 1 }, away)
      place?.animate({ opacity: [0, 0] }, timing)
    } else flight = still.animate({ opacity: 0, offset: 1 }, away)
    const end = () => still.remove()
    if (flight) flight.finished.then(end, end)
    else end()
  }
}
