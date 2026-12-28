import { useLayoutEffect, useRef, type RefObject } from 'react'
import { isStill, timing } from './motion'

/** Lets an element that is as wide as its words grow and shrink smoothly when they change. */
export function useSmoothWidth(ref: RefObject<HTMLElement | null>, words: string) {
  const last = useRef<{ element: HTMLElement; width: number }>(undefined)
  const moving = useRef<Animation>(undefined)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    // It can still be on its way to the width before.
    const shown = element.offsetWidth
    moving.current?.cancel()
    const width = element.offsetWidth
    const before = last.current?.element === element ? (moving.current ? shown : last.current.width) : width
    moving.current = undefined
    last.current = { element, width }
    if (before === width || isStill()) return
    const animation = element.animate([{ width: `${before}px` }, { width: `${width}px` }], timing)
    moving.current = animation
    animation.onfinish = () => {
      if (moving.current === animation) moving.current = undefined
    }
  }, [ref, words])
}
