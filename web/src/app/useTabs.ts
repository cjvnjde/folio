import { useEffect, useMemo, useRef, useState } from 'react'
import type { Entry } from '../api'
import { readStoredJSON, store } from '../lib/storage'
import { useStableCallback } from '../ui/useStableCallback'

const STORAGE_KEY = 'folio.tabs'
const MAX_TABS = 20

function readTabs(): string[] {
  const raw = readStoredJSON(STORAGE_KEY)
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const ids: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item && !seen.has(item)) {
      seen.add(item)
      ids.push(item)
    }
  }
  return ids.slice(-MAX_TABS)
}

function writeTabs(ids: string[]) {
  store(STORAGE_KEY, ids.length ? JSON.stringify(ids) : null)
}

function trimTabs(ids: string[], keep?: string): string[] {
  if (ids.length <= MAX_TABS) return ids
  const trimmed = ids.slice(-MAX_TABS)
  if (keep && !trimmed.includes(keep)) return [...trimmed.slice(1), keep]
  return trimmed
}

/**
 * Universal open tabs for the workspace. Stored per browser so desktop and phone sessions stay
 * independent. Regular navigation focuses an already-open tab or replaces the active tab; explicit
 * new-tab actions (the "+" button, middle-click, Alt-click, context menu, or links from a docked
 * chat) open beside existing tabs.
 */
export function useTabs(entries: Entry[], active?: string) {
  const [ids, setIds] = useState<string[]>(() => {
    const stored = readTabs()
    if (!active) return stored
    return stored.includes(active) ? stored : trimTabs([...stored, active], active)
  })
  const lastActive = useRef<string | undefined>(active)
  const nextAsNewTab = useRef(false)

  const liveById = useMemo(() => {
    const map = new Map<string, Entry>()
    for (const entry of entries) {
      if (!entry.deleted && entry.kind !== 'folder') map.set(entry.id, entry)
    }
    return map
  }, [entries])

  // Keep storage updated when the tab list changes.
  useEffect(() => {
    writeTabs(ids)
  }, [ids])

  // Sync the active open page into the tab list.
  useEffect(() => {
    const prev = lastActive.current
    if (!active) {
      nextAsNewTab.current = false
      return
    }
    // Wait until entries have loaded before pruning or inserting an unknown id.
    if (entries.length > 0 && !liveById.has(active)) {
      nextAsNewTab.current = false
      return
    }
    const asNew = nextAsNewTab.current
    nextAsNewTab.current = false
    lastActive.current = active

    setIds((current) => {
      if (current.includes(active)) return current
      if (asNew || !prev || !current.includes(prev)) {
        const at = prev ? current.indexOf(prev) : -1
        const next =
          asNew && at >= 0
            ? [...current.slice(0, at + 1), active, ...current.slice(at + 1)]
            : [...current, active]
        return trimTabs(next, active)
      }
      // Replace the previously active tab in place so casual navigation doesn't pile up tabs.
      return current.map((id) => (id === prev ? active : id))
    })
  }, [active, entries.length, liveById])

  // Prune tabs whose entries were deleted once the catalog has loaded.
  useEffect(() => {
    if (entries.length === 0) return
    setIds((current) => {
      const kept = current.filter((id) => liveById.has(id))
      if (active && liveById.has(active) && !kept.includes(active)) kept.push(active)
      if (kept.length === current.length && kept.every((id, i) => id === current[i])) return current
      return kept
    })
  }, [entries.length, liveById, active])

  const tabs = useMemo(() => {
    const result: Entry[] = []
    for (const id of ids) {
      const entry = liveById.get(id)
      if (entry) result.push(entry)
    }
    if (active) {
      const current = liveById.get(active)
      if (current && !result.some(({ id }) => id === active)) result.push(current)
    }
    return result
  }, [ids, liveById, active])

  /** Marks the very next navigation to open in a new tab instead of replacing the active one. */
  const openAsNewTab = useStableCallback(() => {
    nextAsNewTab.current = true
  })

  /** Ensures a specific entry stays in the tab list (e.g. before following a chat link). */
  const ensure = useStableCallback((id: string) => {
    if (!id) return
    setIds((current) => (current.includes(id) ? current : trimTabs([...current, id], id)))
  })

  /** Removes a tab and returns the neighbor id to activate if it was the active tab. */
  const close = useStableCallback((id: string): string | undefined => {
    const liveIds = tabs.map((t) => t.id)
    if (liveIds.length <= 1) return undefined
    const at = liveIds.indexOf(id)
    if (at < 0) return undefined
    const neighbor = id === active ? (liveIds[at + 1] ?? liveIds[at - 1]) : undefined
    if (neighbor) lastActive.current = neighbor
    setIds((current) => current.filter((other) => other !== id))
    return neighbor
  })

  /** Closes every tab except `keepId`. */
  const closeOthers = useStableCallback((keepId: string) => {
    lastActive.current = keepId
    setIds([keepId])
  })

  /** Closes all tabs to the right of `anchorId` and returns `anchorId` if the active tab was closed. */
  const closeRight = useStableCallback((anchorId: string): string | undefined => {
    const liveIds = tabs.map((t) => t.id)
    const at = liveIds.indexOf(anchorId)
    if (at < 0 || at === liveIds.length - 1) return undefined
    const kept = liveIds.slice(0, at + 1)
    const activeWasClosed = !!active && !kept.includes(active)
    if (activeWasClosed) lastActive.current = anchorId
    setIds(kept)
    return activeWasClosed ? anchorId : undefined
  })

  return {
    tabs,
    openAsNewTab,
    ensure,
    close,
    closeOthers,
    closeRight,
  }
}
