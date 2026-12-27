import { useSyncExternalStore } from 'react'
import { partKey, type Quoted } from '../../markdown/passages'

// What the chat of a note is about is marked on the page, in the note and in its files. The
// chat says what that is, and the mouse can be on it here or there.

export interface PartMark extends Quoted {
  id: number
  /** It went along with the last message, and not with the one that is being written. */
  sent?: boolean
}
interface Marks {
  note: string
  parts: PartMark[]
  /** The part that the mouse is on, by its `partKey`. */
  lit?: string
}

let now: Marks = { note: '', parts: [] }
const watchers = new Set<() => void>()
function change(next: Marks) {
  now = next
  watchers.forEach((watcher) => watcher())
}

export const partMarks = () => now
export function watchParts(watcher: () => void) {
  watchers.add(watcher)
  return () => void watchers.delete(watcher)
}
export const usePartMarks = () => useSyncExternalStore(watchParts, partMarks)

/** Marks these parts on the page of a note, in place of the ones before. */
export function markParts(note: string, parts: PartMark[]) {
  if (note === now.note && JSON.stringify(parts) === JSON.stringify(now.parts)) return
  change({ note, parts, lit: parts.some((part) => partKey(part) === now.lit) ? now.lit : undefined })
}
/** Lights a part wherever it shows, or none any more. */
export function lightPart(lit?: string) {
  if (lit !== now.lit) change({ ...now, lit })
}
