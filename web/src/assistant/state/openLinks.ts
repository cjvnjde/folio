import type { Entry } from '../../api'
import { findPage, pageIn } from '../../vault/address'

const links = '.ai-answer a[href]'

/** Marks the links of the answers that lead to the open note, so that it is easy to find there. */
export function markOpenLinks(log: HTMLElement, open: string | undefined, entries: Entry[]) {
  const found = new Map<string, boolean>()
  for (const link of log.querySelectorAll<HTMLAnchorElement>(links)) {
    const page = open && pageIn(link)
    if (page && !found.has(page)) found.set(page, findPage(page, entries)?.id === open)
    const is = !!page && !!found.get(page)
    if (is) link.setAttribute('aria-current', 'true')
    else link.removeAttribute('aria-current')
  }
}

const logs = '.ai-composer .ai-log'
// A note that is not on this device can take a while.
const opening = 5000
// The panel slides in, and the text of the chat finds its new width.
const settling = 700

/**
 * Keeps a pressed link of a conversation at its height when the chat moves beside the note that
 * opens, unless the reader goes on scrolling.
 */
export function keepLinkInPlace(link: Element) {
  const before = link.closest(logs)
  const at = [...(before?.querySelectorAll('a') ?? [])].indexOf(link as HTMLAnchorElement)
  if (at < 0) return
  const { top } = link.getBoundingClientRect()
  let end = performance.now() + opening
  let moved = false
  const events = new AbortController()
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown'])
    window.addEventListener(type, () => events.abort(), { capture: true, signal: events.signal })
  function hold() {
    if (events.signal.aborted) return
    if (performance.now() > end) return events.abort()
    // The chat is drawn again in its new place.
    const log = document.querySelector<HTMLElement>(logs)
    const same = log !== before && log?.querySelectorAll('a')[at]
    if (log && same) {
      if (!moved) end = performance.now() + settling
      moved = true
      log.scrollTop += same.getBoundingClientRect().top - top
    }
    requestAnimationFrame(hold)
  }
  requestAnimationFrame(hold)
}
