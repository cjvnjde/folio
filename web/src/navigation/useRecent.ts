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

/**
 * All notes but the open one. Those that were opened in this browser or edited
 * anywhere last come first. The browser keeps when notes were open under the key.
 */
export function useRecent(storageKey: string, entries: Entry[], active: string): Entry[] {
  const [opened, setOpened] = useState(() => visits(storageKey))
  const all = useMemo(() => entries.filter(({ kind, deleted }) => kind === 'note' && !deleted), [entries])
  const open = all.some(({ id }) => id === active) ? active : ''
  useEffect(() => {
    if (!open) return
    setOpened(visit(storageKey, open))
    // It was last seen when another one takes its place.
    return () => setOpened(visit(storageKey, open))
  }, [storageKey, open])
  return useMemo(
    () =>
      all
        .filter(({ id }) => id !== open)
        .map((entry) => ({ entry, time: Math.max(editTime(entry), opened[entry.id] ?? 0) }))
        .sort((a, b) => b.time - a.time || byName(a.entry.path, b.entry.path))
        .map(({ entry }) => entry),
    [all, open, opened],
  )
}
