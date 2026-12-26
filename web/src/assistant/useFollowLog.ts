import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { Pending } from './pageState'

// A question that has no room shows from its start.
function showEnd(log: HTMLElement) {
  const question = log.querySelector(':scope > .ai-question')?.getBoundingClientRect()
  const { top } = log.getBoundingClientRect()
  if (question && question.height > log.clientHeight) log.scrollTop += question.top - top - 12
  else log.scrollTop = log.scrollHeight
}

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
      if (following.current) showEnd(el)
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
    if (active !== null && el && following.current) showEnd(el)
    if (active === null || !el || !pending?.question) return
    // Its pictures and drawings get their height only later.
    const observer = new ResizeObserver(() => {
      if (following.current) showEnd(el)
    })
    for (const question of el.querySelectorAll(':scope > .ai-question')) observer.observe(question)
    return () => observer.disconnect()
  }, [active, log, pending, messages, later])
}
