import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Entry } from '../api'
import { hiddenByOwner, type HiddenChoices } from '../vault/hidden'
import { keepState, readState, stateEntries, watchState } from './appState'

const under = 'hidden:'

const readChoices = (): HiddenChoices =>
  new Map(stateEntries('hidden').map((id) => [id, readState(under + id) === true]))

/** Tells which files the owner has hidden now, for a list that opens. */
export const hiddenNow = (entries: Entry[]) => hiddenByOwner(entries, readChoices())

/** Which files and folders the owner hid, on any device, and how to change that. */
export function useHidden(entries: Entry[]) {
  const [choices, setChoices] = useState(readChoices)
  useEffect(
    // It is about the files and not about this window, so other tabs count too.
    () => watchState((key) => key.startsWith(under) && setChoices(readChoices())),
    [],
  )
  /** Changes some of them. Without a value, Folio decides about the file again. */
  const choose = useCallback((changes: Iterable<readonly [id: string, hidden: boolean | undefined]>) => {
    for (const [id, hidden] of changes) keepState(under + id, hidden)
    setChoices(readChoices())
  }, [])
  const hides = useMemo(() => hiddenByOwner(entries, choices), [entries, choices])
  return { choices, choose, hides }
}
export type Hiding = ReturnType<typeof useHidden>
