import type { Thread } from '../../api'
import { isImageReference, isVideoReference } from '../../editor/media/imageReference'
import { folded, oneForm, startOf } from '../../lib/text'
import { plainText } from '../../markdown/plain'

/** A short name for the passage a comment is on. */
export function threadCaption({ quote, visible }: Thread) {
  const text = quote.trimStart()
  if (isVideoReference(text)) return 'Video'
  if (/^<img\b/i.test(text) || isImageReference(text)) return 'Image'
  if (/^[^\n]*\|[^\n]*\n\s*\|?\s*:?-+:?\s*\|/.test(text)) return 'Table'
  if (/^(?:`{3,}|~{3,})mermaid\b/i.test(text)) return 'Mermaid diagram'
  if (/^(?:`{3,}|~{3,})[ \t]*folio-chart\b/.test(text)) return 'Chart'
  if (/^(?:(?:`{3,}|~{3,})html-embed\b|<iframe\b)/i.test(text)) return 'HTML preview'
  if (text.startsWith('$$')) return 'Equation'
  return visible || quote
}

/** The last message in one line, or the one with the words that the owner looks for. */
export function threadPreview({ messages }: Thread, words: string) {
  const needle = folded(words)
  const has = (text: string) => folded(text).includes(needle)
  const message = (needle && messages.findLast(({ text }) => has(text))) || messages.at(-1)
  if (!message) return ''
  const text = oneForm(plainText(message.text).replace(/\s+/g, ' ') || message.text)
  const at = needle ? folded(text).indexOf(needle) : 0
  // The line has room for only a few words, so it starts close to them.
  const from = at > 24 ? text.lastIndexOf(' ', at - 12) + 1 : 0
  return (from ? '…' : '') + startOf(text.slice(from), 300)
}
