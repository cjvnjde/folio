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
  // The part that the mouse is on, by its `partKey`. Only the other side shows it: what is under
  // the mouse needs no light, and the chat would show the same thing twice.
  /** The one to light on the page, for the mouse in the chat. */
  onPage?: string
  /** The one to light in the chat, for the mouse on the page. */
  inChat?: string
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
  const still = (key?: string) => (parts.some((part) => partKey(part) === key) ? key : undefined)
  change({ note, parts, onPage: still(now.onPage), inChat: still(now.inChat) })
}
/** Lights a part on the page, or none any more. */
export function lightOnPage(onPage?: string) {
  if (onPage !== now.onPage) change({ ...now, onPage })
}
/** Lights a part in the chat, or none any more. */
export function lightInChat(inChat?: string) {
  if (inChat !== now.inChat) change({ ...now, inChat })
}
