import { startOf, withoutEscapes } from '../lib/text'
import { withChatNames } from './links'

// The server cuts it there too (internal/ai/chats.go).
export const longestTitle = 120

// What the message points at (src/assistant/parts.ts) says nothing at the start.
const label = /@(quote|image|selection):(\d+)/g
const labelsFirst = new RegExp(`^(?:${label.source}\\s*)+`)

/** What a chat without a name is called: the start of its first message. */
export function titleOf(message = '') {
  const start = withChatNames(message.trim())
  const text = (start.replace(labelsFirst, '') || start).replace(label, '@$1 $2')
  const line = withoutEscapes(text.split('\n', 1)[0]).replace(/\s+/g, ' ').trim()
  return line.length > longestTitle ? startOf(line, longestTitle - 1).trimEnd() + '…' : line
}
