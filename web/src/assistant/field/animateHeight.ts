import { flushSync } from 'react-dom'
import { isStill, timing } from '../../ui/motion'

/** Runs an update that changes the height of an element, and lets it grow or shrink smoothly. */
export function animateHeight(element: HTMLElement | null, update: () => void) {
  // Measure both intrinsic sizes so even a short conversation grows smoothly.
  const height = element?.getBoundingClientRect().height
  flushSync(update)
  if (!element || !height || isStill()) return
  element.animate(
    [
      { height: height + 'px', maxHeight: height + 'px' },
      { height: element.offsetHeight + 'px', maxHeight: element.offsetHeight + 'px' },
    ],
    { ...timing, duration: 230 },
  )
}
