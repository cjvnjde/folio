import { flushSync } from 'react-dom'

/** Runs an update that changes the height of an element, and lets it grow or shrink smoothly. */
export function animateHeight(element: HTMLElement | null, update: () => void) {
  // Measure both intrinsic sizes so even a short conversation grows smoothly.
  const height = element?.getBoundingClientRect().height
  flushSync(update)
  if (!element || !height || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  element.animate(
    [
      { height: height + 'px', maxHeight: height + 'px' },
      { height: element.offsetHeight + 'px', maxHeight: element.offsetHeight + 'px' },
    ],
    { duration: 230, easing: 'cubic-bezier(.2,.75,.25,1)' },
  )
}
