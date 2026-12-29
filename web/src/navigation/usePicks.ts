import { useMemo, useRef, useState } from 'react'
import type { Entry } from '../api'
import { hasRow, type Row, type Tree } from './tree'

/** Entries picked with Cmd/Ctrl- or Shift-click, apart from the open note. */
export function usePicks(tree: Tree, rows: Row[], active: string) {
  const [picks, setPicks] = useState<Set<string>>(() => new Set())
  const picked = useMemo(() => new Set([...picks].filter((id) => hasRow(tree, { id }))), [picks, tree])
  // Where a range starts.
  const anchor = useRef('')
  const indexOf = (id: string) => rows.findIndex((row) => row.entry.id === id)
  function pickRange(from: number, to: number) {
    setPicks(new Set(rows.slice(Math.min(from, to), Math.max(from, to) + 1).map((row) => row.entry.id)))
  }
  // A picked entry stands for all of them.
  function group(id: string): Entry[] {
    if (picked.has(id) && picked.size > 1)
      return [...picked].map((pick) => tree.byId.get(pick)!).sort((a, b) => a.path.localeCompare(b.path))
    const entry = tree.byId.get(id)
    return entry ? [entry] : []
  }
  return {
    picked,
    group,
    clear: () => setPicks(new Set()),
    pickAll: () => pickRange(0, rows.length - 1),
    // A plain click clears the picks and starts the next range.
    start(id: string) {
      setPicks(new Set())
      anchor.current = id
    },
    toggle(id: string) {
      // The open note starts a new selection, as in a file manager.
      const next = new Set(picked.size ? picked : indexOf(active) === -1 ? [] : [active])
      if (!next.delete(id)) next.add(id)
      setPicks(next)
      anchor.current = id
    },
    pickTo(index: number) {
      const from = indexOf(anchor.current || active)
      pickRange(from === -1 ? index : from, index)
    },
    // The focus moved from one row to another with Shift.
    pickAlong(from: number, to: number) {
      if (!picked.size) anchor.current = rows[from].entry.id
      const start = indexOf(anchor.current)
      pickRange(start === -1 ? from : start, to)
    },
  }
}
