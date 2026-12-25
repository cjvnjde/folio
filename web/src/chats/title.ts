// The server cuts it there too (internal/ai/chats.go).
export const longestTitle = 120

/** What a chat without a name is called: the start of its first message. */
export function titleOf(message = '') {
  const line = message.trim().split('\n', 1)[0].replace(/\s+/g, ' ').trim()
  return line.length > longestTitle ? line.slice(0, longestTitle - 1).trimEnd() + '…' : line
}
