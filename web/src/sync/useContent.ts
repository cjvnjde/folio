import { useState } from 'react'
import type { Entry } from '../api'
import { sameContent } from './model'

/**
 * A file for an effect that loads what is in it. The object stays the same until the file has
 * other content, so nothing loads again when the server confirms an upload or the file moves.
 */
export function useContent(entry: Entry) {
  const [last, setLast] = useState({ entry, content: entry })
  if (last.entry === entry) return last.content
  const same = last.entry.id === entry.id && sameContent(last.entry, entry)
  const content = same ? last.content : entry
  setLast({ entry, content })
  return content
}
