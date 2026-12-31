import { useLayoutEffect, useRef, type RefObject } from 'react'
import { isStill, timing } from './motion'

const isOn = ':is([aria-pressed="true"], [aria-selected="true"])'

/** Lets the mark of a switch with the class `segments` move to the choice that is on now. */
export function useSlidingMark(host: RefObject<HTMLElement | null>, value: unknown) {
  const last = useRef<Element>(undefined)
  useLayoutEffect(() => {
    const before = last.current
    const now = host.current?.querySelector(isOn) ?? undefined
    last.current = now
    if (!now || !before?.isConnected || before === now || isStill()) return
    const [from, to] = [before.getBoundingClientRect(), now.getBoundingClientRect()]
    now.animate(
      [{ translate: `${from.left - to.left}px ${from.top - to.top}px`, width: `${from.width}px` }, {}],
      { ...timing, pseudoElement: '::before' },
    )
  }, [host, value])
}
