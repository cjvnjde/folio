import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Entry } from '../api'
import { byName } from '../lib/text'
import { keepState, readState, stateEntries, watchState } from './appState'

const under = 'pinned:'

// Each has its place in the list. So two devices can pin something at the same time, and what is
// deleted for good takes its pin along.
const readPlaces = (): ReadonlyMap<string, number> =>
  new Map(
    stateEntries('pinned').flatMap((id) => {
      const place = readState(under + id)
      return typeof place === 'number' ? [[id, place]] : []
    }),
  )

/** The files and folders that the owner pinned, on any device, and how to change that. */
export function usePins(entries: Entry[]) {
  const [places, setPlaces] = useState(readPlaces)
  useEffect(
    // It is about the files and not about this window, so other tabs count too.
    () => watchState((key) => key.startsWith(under) && setPlaces(readPlaces())),
    [],
  )
  /** The IDs of what is pinned, also in the trash: from there, it comes back to its place. */
  const pinned = useMemo<ReadonlySet<string>>(() => new Set(places.keys()), [places])
  const list = useMemo(() => {
    const place = ({ id }: Entry) => places.get(id)!
    return entries
      .filter(({ id, deleted }) => !deleted && places.has(id))
      .sort((a, b) => place(a) - place(b) || byName(a.path, b.path))
  }, [entries, places])
  /** New ones go to the end of the list. */
  const pin = useCallback((ids: string[], on: boolean) => {
    const before = readPlaces()
    let last = Math.max(0, ...before.values())
    for (const id of ids)
      if (!on) keepState(under + id, undefined)
      else if (!before.has(id)) keepState(under + id, ++last)
    setPlaces(readPlaces())
  }, [])
  /** Puts them in this order. */
  const sort = useCallback((ids: string[]) => {
    for (const [index, id] of ids.entries()) keepState(under + id, index + 1)
    setPlaces(readPlaces())
  }, [])
  return { list, pinned, pin, sort }
}
export type Pins = ReturnType<typeof usePins>
