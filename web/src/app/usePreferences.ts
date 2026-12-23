import { useCallback, useEffect, useState } from 'react'
import { readStoredJSON, store } from '../lib/storage'
import { parsePreferences, type Preferences } from './preferences'

/** The preferences of this browser, and a way to change some of them. */
export function usePreferences(storageKey: string, aiConfigured: boolean) {
  const key = storageKey + 'preferences'
  const [prefs, setPrefs] = useState(() => parsePreferences(readStoredJSON(key), aiConfigured))
  useEffect(() => void store(key, JSON.stringify(prefs)), [prefs, key])
  const update = useCallback(
    (change: Partial<Preferences>) => setPrefs((previous) => ({ ...previous, ...change })),
    [],
  )
  return [prefs, update] as const
}
