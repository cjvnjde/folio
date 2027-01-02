import type { MouseEvent } from 'react'
import { chatAt } from '../chats/links'
import { pageIn } from '../vault/address'
import { decodeFragment } from '../vault/links'

/**
 * The page or the chat a click opens inside the app. Nothing when it is not on a link to
 * one, or is meant for the browser, such as one that opens a new tab. `words` are those
 * that a source label cites, and `from` says where the link is.
 */
export function clickedPage(event: MouseEvent, middle = false) {
  if (event.defaultPrevented || event.button !== (middle ? 1 : 0)) return
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const link = (event.target as Element).closest('a')
  if (!link || link.target || link.hasAttribute('download') || link.origin !== location.origin) return
  const chat = chatAt(link.pathname + link.search + link.hash)
  if (chat) return { chat }
  const page = pageIn(link)
  const anchor = decodeFragment(link.hash.slice(1)) || undefined
  const from = link.closest('.ai-composer') ? 'chat' : link.closest('.ai-card') ? 'comment' : 'note'
  return page && { element: link, page, anchor, words: link.dataset.quote, from }
}
