import { useEffect, useMemo, useState } from 'react'
import type { Entry } from '../api'
import { byName } from '../lib/text'
import { keepState, readState, stateEntries, watchState } from '../sync/appState'
import { editTime } from '../vault/dates'

const under = 'opened:'
const most = 100

/** When notes were open the last time, on any device. */
function visits() {
  const times = stateEntries('opened').map((id) => [id, Number(readState(under + id))] as const)
  return new Map(times.filter(([, time]) => time > 0).sort(([, a], [, b]) => b - a))
}
function visit(id: string) {
  keepState(under + id, Date.now())
  const all = visits()
  for (const old of [...all.keys()].slice(most)) {
    keepState(under + old, undefined)
    all.delete(old)
  }
  return all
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

/** Puts a note into the order, before the first one that was open earlier. All are by their time. */
function putBack(order: string[], id: string, all: string[]) {
  const earlier = new Set(all.slice(all.indexOf(id) + 1))
  const place = order.findIndex((other) => earlier.has(other))
  return order.toSpliced(place < 0 ? order.length : place, 0, id)
}

/**
 * The notes that were opened or edited last, on any device.
 *
 * - `recent` has a few for the sidebar, the open one too, but none that `hides` leaves out. Their
 *   order changes only when a note closes, so the list stays still while somebody reads or writes.
 *   What `hides` leaves out no longer comes back at once.
 * - `latest` has all notes but the open one, always in the current order.
 */
export function useRecent(entries: Entry[], active: string, hides: (entry: Entry) => boolean = () => false) {
  const [opened, setOpened] = useState(visits)
  useEffect(
    () =>
      watchState((key, by) => {
        if (by === 'device' && key.startsWith(under)) setOpened(visits())
      }),
    [],
  )
  const notes = useMemo(
    () => new Map(entries.filter((e) => e.kind === 'note' && !e.deleted).map((e) => [e.id, e])),
    [entries],
  )
  const open = notes.has(active) ? active : ''
  useEffect(() => {
    if (!open) return
    setOpened(visit(open))
    // It was last seen when another one takes its place.
    return () => setOpened(visit(open))
  }, [open])
  const sorted = useMemo(
    () =>
      [...notes.values()]
        .map((entry) => ({ entry, time: Math.max(editTime(entry), opened.get(entry.id) ?? 0) }))
        .sort((a, b) => b.time - a.time || byName(a.entry.path, b.entry.path))
        .map(({ entry }) => entry),
    [notes, opened],
  )
  const latest = useMemo(() => sorted.filter(({ id }) => id !== open), [sorted, open])

  const [settled, setSettled] = useState({ open: '', order: [] as string[], away: new Set<string>() })
  const recent = useMemo(
    () =>
      settled.order
        .flatMap((id) => notes.get(id) ?? [])
        .filter((entry) => !hides(entry))
        .slice(0, rows),
    [settled.order, notes, hides],
  )
  const [listed, away] = useMemo(() => {
    const ids = (list: Entry[]) => list.map(({ id }) => id)
    return [ids(sorted.filter((entry) => !hides(entry))), new Set(ids(sorted.filter(hides)))]
  }, [sorted, hides])
  const back = useMemo(() => listed.filter((id) => settled.away.has(id)), [listed, settled.away])
  // The notes load after the app starts.
  const starts = !settled.order.length && listed.length > 0
  if (starts || settled.open !== open) {
    const shown = recent.map(({ id }) => id)
    const closed = listed.includes(settled.open) ? settled.open : ''
    const order = starts || settled.open ? reorder(listed, shown, closed, open) : settled.order
    setSettled({ open, order, away })
  } else if (back.length) {
    const missing = back.filter((id) => !settled.order.includes(id))
    const order = missing.reduce((order, id) => putBack(order, id, listed), settled.order)
    setSettled({ open, order, away })
  }
  return { recent, latest }
}
