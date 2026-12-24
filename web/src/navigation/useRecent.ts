import { useEffect, useMemo, useState } from 'react'
import type { Entry } from '../api'
import { readStoredJSON, store } from '../lib/storage'
import type { Session } from '../session/session'
import { editTime } from '../vault/dates'
import { byName } from '../vault/noteFolders'

type Visits = Record<string, number>
const visits = (key: string) => (readStoredJSON(key) ?? {}) as Visits

/** What the names begin with under which the sidebar keeps something in this browser. */
export const sidebarKey = ({ vaultId, ownerId, deviceId }: Session) =>
  `folio:${vaultId}:${ownerId}:${deviceId}:`

// Other tabs write under the same key, so this starts from what is there now.
function visit(key: string, id: string) {
  const all = Object.entries({ ...visits(key), [id]: Date.now() }).sort(([, a], [, b]) => b - a)
  const kept = Object.fromEntries(all.slice(0, 100))
  store(key, JSON.stringify(kept))
  return kept
}

/** How many notes the sidebar has room for. */
const rows = 4

/**
 * The order after one note closed, by the IDs. The note that opens keeps the row
 * that it has, so opening a recent note never moves it or pushes it out.
 */
function reorder(latest: string[], shown: string[], closed: string, opened: string) {
  const order = latest.filter((id) => id !== closed)
  if (closed) order.unshift(closed)
  const row = shown.indexOf(opened)
  if (row < 0) return order
  const others = order.filter((id) => id !== opened)
  others.splice(row, 0, opened)
  return others
}

/**
 * The notes that were opened in this browser or edited anywhere last. The
 * browser keeps when notes were open under the key.
 *
 * - `recent` has a few for the sidebar, the open one too. Their order changes only
 *   when a note closes, so the list stays still while somebody reads or writes.
 * - `latest` has all notes but the open one, always in the current order.
 */
export function useRecent(storageKey: string, entries: Entry[], active: string) {
  const [opened, setOpened] = useState(() => visits(storageKey))
  const notes = useMemo(
    () => new Map(entries.filter((e) => e.kind === 'note' && !e.deleted).map((e) => [e.id, e])),
    [entries],
  )
  const open = notes.has(active) ? active : ''
  useEffect(() => {
    if (!open) return
    setOpened(visit(storageKey, open))
    // It was last seen when another one takes its place.
    return () => setOpened(visit(storageKey, open))
  }, [storageKey, open])
  const sorted = useMemo(
    () =>
      [...notes.values()]
        .map((entry) => ({ entry, time: Math.max(editTime(entry), opened[entry.id] ?? 0) }))
        .sort((a, b) => b.time - a.time || byName(a.entry.path, b.entry.path))
        .map(({ entry }) => entry),
    [notes, opened],
  )
  const latest = useMemo(() => sorted.filter(({ id }) => id !== open), [sorted, open])

  const [settled, setSettled] = useState({ open: '', order: [] as string[] })
  const recent = useMemo(
    () => settled.order.flatMap((id) => notes.get(id) ?? []).slice(0, rows),
    [settled.order, notes],
  )
  // The notes load after the app starts.
  const starts = !settled.order.length && sorted.length > 0
  if (starts || settled.open !== open) {
    const ids = (list: Entry[]) => list.map(({ id }) => id)
    const order =
      starts || settled.open ? reorder(ids(sorted), ids(recent), settled.open, open) : settled.order
    setSettled({ open, order })
  }
  return { recent, latest }
}
