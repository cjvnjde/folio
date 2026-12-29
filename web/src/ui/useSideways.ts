import { useLayoutEffect, useRef } from 'react'

/**
 * Fades the ends of a `sideways` row where it goes on. The wheel moves it as well. What is `current` in
 * it stays in view when that changes, or the room for the row.
 */
export function useSideways<T extends HTMLElement>(count: number, current?: string) {
  const row = useRef<T>(null)
  useLayoutEffect(() => {
    const element = row.current!
    const show = () =>
      element.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const measure = () => {
      const { scrollLeft, scrollWidth, clientWidth } = element
      element.classList.toggle('has-before', scrollLeft > 1)
      element.classList.toggle('has-after', scrollWidth - clientWidth - scrollLeft > 1)
    }
    const turn = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
      const before = element.scrollLeft
      element.scrollLeft += event.deltaY
      if (element.scrollLeft !== before) event.preventDefault()
    }
    const fit = () => {
      if (current) show()
      measure()
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    for (const child of element.children) observer.observe(child)
    element.addEventListener('scroll', measure, { passive: true })
    element.addEventListener('wheel', turn, { passive: false })
    return () => {
      observer.disconnect()
      element.removeEventListener('scroll', measure)
      element.removeEventListener('wheel', turn)
    }
  }, [count, current])
  return row
}
