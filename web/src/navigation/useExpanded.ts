import { useCallback, useEffect, useRef, useState } from 'react'
import type { Entry } from '../api'
import { keepState, readState, stateEntries, watchState } from '../sync/appState'
import { useStableCallback } from '../ui/useStableCallback'
import { dirname } from '../vault/paths'
import { inFolder, type Tree } from './tree'

const under = 'folder:'

/** The open folders of this tab by ID. They follow the other devices, but not the other tabs. */
export function useExpanded(tree: Tree) {
  const [expanded, setExpanded] = useState(() => new Set(stateEntries('folder')))
  const kept = useRef(expanded)
  useEffect(() => {
    const before = kept.current
    kept.current = expanded
    for (const id of before) if (!expanded.has(id)) keepState(under + id, undefined)
    for (const id of expanded) if (!before.has(id)) keepState(under + id, true)
  }, [expanded])
  useEffect(
    () =>
      watchState((key, by) => {
        if (by !== 'device' || !key.startsWith(under)) return
        const id = key.slice(under.length)
        const open = !!readState(key)
        setExpanded((previous) => {
          if (previous.has(id) === open) return previous
          const next = new Set(previous)
          if (open) next.add(id)
          else next.delete(id)
          return next
        })
      }),
    [],
  )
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
  // Collapses every folder, or only those inside a focused folder.
  const collapse = useStableCallback((root: string = '') =>
    setExpanded((previous) => {
      if (!root) return previous.size ? new Set() : previous
      let changed = false
      const next = new Set<string>()
      for (const id of previous) {
        const entry = tree.byId.get(id)
        if (entry && inFolder(entry.path, root)) changed = true
        else next.add(id)
      }
      return changed ? next : previous
    }),
  )
  return { expanded, expand, toggle, collapse }
}
