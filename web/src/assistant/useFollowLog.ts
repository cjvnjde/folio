import { useLayoutEffect, useRef, type RefObject } from 'react'
import { drawnEvent } from './drawAnswer'
import type { Pending } from './pageState'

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
    function track() {
      // While the panel unfolds, its own scrolling isn't that of the reader.
      if (el.clientHeight === height) following.current = below(content!, panel) < 24
    }
    el.addEventListener('scroll', track, { passive: true })
    // The end stays in view when a keyboard or a swipe makes the panel shorter.
    const observer = new ResizeObserver(() => {
      height = el.clientHeight
      if (following.current) showEnd(content)
    })
    observer.observe(el)
    // Drawings and pictures of an answer get their height only later.
    const grown = () => {
      if (following.current) showEnd(content)
    }
    content.addEventListener(drawnEvent, grown)
    content.addEventListener('load', grown, true)
    return () => {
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
