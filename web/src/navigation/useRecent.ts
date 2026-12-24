import { useEffect, useMemo, useState } from 'react'
import type { Entry } from '../api'
import { readStoredJSON, store } from '../lib/storage'
import { editTime } from '../vault/dates'
import { byName } from '../vault/noteFolders'
import type { Tree } from './tree'

type Visits = Record<string, number>
const visits = (key: string) => (readStoredJSON(key) ?? {}) as Visits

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
export function useRecent(storageKey: string, tree: Tree, active: string): Entry[] {
  const [opened, setOpened] = useState(() => visits(storageKey))
  const open = tree.byId.get(active)?.kind === 'note' ? active : ''
  useEffect(() => {
    if (!open) return
    setOpened(visit(storageKey, open))
    // It was last seen when another one takes its place.
    return () => setOpened(visit(storageKey, open))
  }, [storageKey, open])
  return useMemo(() => {
    const notes: { entry: Entry; time: number }[] = []
    for (const entry of tree.byId.values())
      if (entry.kind === 'note' && entry.id !== open)
        notes.push({ entry, time: Math.max(editTime(entry), opened[entry.id] ?? 0) })
    notes.sort((a, b) => b.time - a.time || byName(a.entry.path, b.entry.path))
    return notes.map(({ entry }) => entry)
  }, [tree, open, opened])
}
