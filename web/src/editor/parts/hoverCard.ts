import type { EditorView } from '@codemirror/view'
import { appBars } from './toolbar'

// How far the card is from its line, and from the edges of the page.
const GAP = 8

/** The line that a card is for, and where the card should start. */
export interface Beside {
  left: number
  top: number
  bottom: number
}

/**
 * A card with a preview of what is at a line of the note, until the signal ends it. It goes below
 * the line, or above it when there is more room. The mouse is never over it.
 */
export function hoverCard(
  view: EditorView,
  className: string,
  line: Beside,
  mostHeight: number,
  shown: AbortSignal,
) {
  const card = document.createElement('div')
  card.className = `folio-hover-card ${className}`
  card.role = 'tooltip'
  const page = view.dom.getBoundingClientRect()
  const bars = appBars(view)
  // It is small enough to fit there in whole.
  const above = line.top - page.top - bars.top - GAP,
    below = page.bottom - bars.bottom - line.bottom - 2 * GAP
  card.style.setProperty('--room', `${Math.min(mostHeight, Math.max(above, below))}px`)
  const place = () => {
    const { offsetWidth: width, offsetHeight: height } = card
    const under = height <= below || (height > above && below > above)
    const left = Math.max(page.left + GAP, Math.min(line.left, page.right - width - GAP))
    card.style.left = `${left - page.left}px`
    card.style.top = `${(under ? line.bottom + GAP : line.top - GAP - height) - page.top}px`
    card.classList.toggle('is-above', !under)
  }
  const observer = new ResizeObserver(place)
  view.dom.append(card)
  shown.addEventListener(
    'abort',
    () => {
      observer.disconnect()
      card.remove()
    },
    { once: true },
  )
  return {
    card,
    /** Shows it, once there is something in it. */
    show: () => {
      place()
      card.classList.add('is-ready')
      observer.observe(card)
    },
  }
}
