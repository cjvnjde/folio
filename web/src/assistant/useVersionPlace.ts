import { useLayoutEffect, useRef, type RefObject } from 'react'

// What comes before a message is the same in all of its versions.
const arrowsIn = (log: HTMLElement) => [...log.querySelectorAll<HTMLElement>('.ai-versions')]
const topOf = (arrows: HTMLElement) => arrows.getBoundingClientRect().top

/**
 * Shows another version of a message in the place of the one before it, however much follows:
 * its arrows stay under the mouse and keep the focus. Has to come after `useFollowLog`,
 * which would go to the end. What it returns has to know the arrow before the version changes.
 */
export function useVersionPlace(log: RefObject<HTMLElement | null>, version: unknown) {
  const left = useRef<{ index: number; top: number; next: boolean }>(undefined)
  useLayoutEffect(() => {
    const from = left.current
    left.current = undefined
    const arrows = from && log.current && arrowsIn(log.current)[from.index]
    if (!arrows) return
    log.current!.scrollTop += topOf(arrows) - from.top
    const [previous, next] = arrows.querySelectorAll('button')
    // At the last version there is only the way back.
    const forward = from.next ? !next.disabled : previous.disabled
    ;(forward ? next : previous).focus({ preventScroll: true })
  }, [log, version])
  return (arrow: HTMLElement) => {
    const arrows = arrow.closest<HTMLElement>('.ai-versions')!
    left.current = {
      index: arrowsIn(log.current!).indexOf(arrows),
      top: topOf(arrows),
      next: arrow === arrows.lastElementChild,
    }
  }
}
