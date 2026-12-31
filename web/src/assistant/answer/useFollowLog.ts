import { useLayoutEffect, useRef, type RefObject } from 'react'
import { drawnEvent } from './drawAnswer'
import type { Pending } from '../state/pageState'

// The panel of comments scrolls as a whole, and other comments can come after this one.
const panelOf = (log: HTMLElement) => log.closest<HTMLElement>('.comments-panel .ai-threads')

// How far the end of the conversation is below what shows. In the panel, the field for a
// reply is a part of it.
function below(log: HTMLElement, panel: HTMLElement | null) {
  if (!panel) return log.scrollHeight - log.scrollTop - log.clientHeight
  const end = (log.closest('.ai-card') ?? log).getBoundingClientRect().bottom
  return end + 12 - panel.getBoundingClientRect().bottom
}

// A question that has no room shows from its start.
function showEnd(log: HTMLElement) {
  const panel = panelOf(log)
  if (panel) {
    panel.scrollTop += Math.max(0, below(log, panel))
    return
  }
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
    const content = log.current
    if (active === null || !content) return
    const panel = panelOf(content)
    const el = panel ?? content
    // Who opens a comment in the panel reads it from its start.
    following.current = !panel
    let height = el.clientHeight
    // While it waits for the next frame to show the end, and from where it goes on then.
    let frame = 0
    let from = 0
    // Where it was before it followed a new height, until it scrolls again.
    let before: number | undefined
    function track() {
      // While the panel unfolds, its own scrolling isn't that of the reader.
      if (el.clientHeight !== height) return
      // Safari on a phone takes the scrolling back while its keyboard comes up.
      const undone = following.current && el.scrollTop === before
      before = undefined
      if (undone) showEnd(content!)
      // What was drawn since the last frame moved the end away, and not the reader.
      following.current =
        below(content!, panel) < 24 || (!!frame && following.current && el.scrollTop >= from)
    }
    el.addEventListener('scroll', track, { passive: true })
    // The end stays in view when a keyboard or a swipe makes the panel shorter.
    const observer = new ResizeObserver(() => {
      height = el.clientHeight
      if (!following.current) return
      before = el.scrollTop
      showEnd(content)
      if (el.scrollTop === before) before = undefined
    })
    observer.observe(el)
    // Drawings and pictures of an answer get their height only later. A long chat has hundreds of
    // them: to look for the end after each would lay out all of it as often.
    const grown = () => {
      if (frame || !following.current) return
      from = el.scrollTop
      frame = requestAnimationFrame(() => {
        frame = 0
        if (following.current) showEnd(content)
      })
    }
    content.addEventListener(drawnEvent, grown)
    content.addEventListener('load', grown, true)
    return () => {
      cancelAnimationFrame(frame)
      el.removeEventListener('scroll', track)
      content.removeEventListener(drawnEvent, grown)
      content.removeEventListener('load', grown, true)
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
