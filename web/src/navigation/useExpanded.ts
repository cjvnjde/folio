import { useCallback, useEffect, useState } from 'react'
import type { Entry } from '../api'
import { readStoredJSON, store } from '../lib/storage'
import { useStableCallback } from '../ui/useStableCallback'
import { dirname } from '../vault/paths'
import type { Tree } from './tree'

function readExpanded(key: string) {
  const stored = readStoredJSON(key)
  return new Set<string>(Array.isArray(stored) ? stored : [])
}

/** The open folders by ID. This browser keeps them under the key. */
export function useExpanded(storageKey: string, tree: Tree) {
  const [expanded, setExpanded] = useState(() => readExpanded(storageKey))
  useEffect(() => void store(storageKey, JSON.stringify([...expanded])), [storageKey, expanded])
  // Opens a folder and the ones it is in.
  const expand = useStableCallback((path: string) =>
    setExpanded((previous) => {
      const closed: string[] = []
      for (let current = path; current; current = dirname(current)) {
        const entry = tree.paths.get(current)
        if (entry?.kind === 'folder' && !previous.has(entry.id)) closed.push(entry.id)
      }
      return closed.length ? new Set([...previous, ...closed]) : previous
    }),
  )
  const toggle = useCallback(
    (folder: Entry) =>
      setExpanded((previous) => {
        const next = new Set(previous)
        if (!next.delete(folder.id)) next.add(folder.id)
        return next
      }),
    [],
  )
  const collapse = useCallback(() => setExpanded(new Set()), [])
  return { expanded, expand, toggle, collapse }
}
