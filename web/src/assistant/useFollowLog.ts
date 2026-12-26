import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { Pending } from './pageState'

/**
 * Keeps the end of a conversation in view until the reader scrolls up. A newly
 * opened conversation and a new request, also in a comment, start it again.
 * Without an active conversation nothing scrolls.
 */
export function useFollowLog(
  log: RefObject<HTMLDivElement | null>,
  active: string | null,
  pending: Pending | undefined,
  messages: unknown,
  /** What else can appear below the last message. */
  later?: unknown,
) {
  const following = useRef(true)
  const request = useRef<AbortController | undefined>(undefined)
  useLayoutEffect(() => {
    const el = log.current
    if (active === null || !el) return
    following.current = true
    let height = el.clientHeight
    function track() {
      // While the panel unfolds, its own scrolling isn't that of the reader.
      if (el?.clientHeight === height)
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
    }
    el.addEventListener('scroll', track, { passive: true })
    // The end stays in view when a keyboard or a swipe makes the panel shorter.
    const observer = new ResizeObserver(() => {
      height = el.clientHeight
      if (following.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    return () => {
      el.removeEventListener('scroll', track)
      observer.disconnect()
    }
  }, [active, log])
  useLayoutEffect(() => {
    if (pending && pending.controller !== request.current) following.current = true
    request.current = pending?.controller
    const el = log.current
    if (active !== null && el && following.current) el.scrollTop = el.scrollHeight
  }, [active, log, pending, messages, later])
}
