import type { MouseEvent } from 'react'
import { pageIn } from '../vault/address'
import { decodeFragment } from '../vault/links'

/**
 * The page a click opens inside the app. Nothing when it is not on a link to a
 * page, or is meant for the browser, such as one that opens a new tab. `words` are those
 * that a source label cites.
 */
export function clickedPage(event: MouseEvent) {
  if (event.defaultPrevented || event.button) return
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const link = (event.target as Element).closest('a')
  if (!link || link.target || link.hasAttribute('download') || link.origin !== location.origin) return
  const page = pageIn(link)
  const anchor = decodeFragment(link.hash.slice(1)) || undefined
  return page && { page, anchor, words: link.dataset.quote, inChat: !!link.closest('.ai-composer, .ai-card') }
}
