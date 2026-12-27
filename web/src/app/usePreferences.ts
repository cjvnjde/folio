import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { readStoredJSON, store } from '../lib/storage'
import { setShortcuts } from '../ui/commands'
import { change, parsePreferences, withSettings, type Preferences } from './preferences'

/**
 * The preferences of this browser, and a way to change some of them. The settings
 * follow the other tabs. The panels of each tab stay as they are, and the next
 * tab opens with what changed last.
 */
export function usePreferences(storageKey: string, aiConfigured: boolean) {
  const key = storageKey + 'preferences'
  const read = useCallback(() => parsePreferences(readStoredJSON(key), aiConfigured), [key, aiConfigured])
  const [prefs, setPrefs] = useState(read)
  const update = useCallback(
    (changes: Partial<Preferences>) => {
      // Other tabs write under the same key, so this keeps what is there now.
      store(key, JSON.stringify(change(read(), changes)))
      setPrefs((previous) => change(previous, changes))
    },
    [key, read],
  )
  useEffect(() => {
    const follow = (event: StorageEvent) => {
      if (event.key === key) setPrefs((previous) => withSettings(previous, read()))
    }
    window.addEventListener('storage', follow)
    return () => window.removeEventListener('storage', follow)
  }, [key, read])
  const { shortcuts } = prefs
  useLayoutEffect(() => setShortcuts(shortcuts), [shortcuts])
  return [prefs, update] as const
}
