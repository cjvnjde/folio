import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useState } from 'react'
import { keepState, readState, watchState } from '../sync/appState'
import { watchLocalSpelling } from '../sync/noteSpelling'
import { setShortcuts } from '../ui/commands'
import { change, isSetting, parsePreferences, preferences, type Preferences } from './preferences'

const under = 'prefs.'

/**
 * The preferences, which are the same on all devices, and a way to change some of them. They
 * follow another device at once. In another tab of this browser, only the settings do: the
 * panels of each tab stay as they are, and the next tab opens with what changed last.
 */
export function usePreferences(aiConfigured: boolean) {
  const read = () => {
    const kept = preferences.map((name) => [name, readState(under + name)])
    return parsePreferences(Object.fromEntries(kept), aiConfigured)
  }
  const [prefs, setPrefs] = useState(read)
  const update = useCallback((changes: Partial<Preferences>) => {
    // Which panel is open at the right is a matter of each visit.
    const { side: _side, ...kept } = changes
    for (const [name, value] of Object.entries(kept)) keepState(under + name, value)
    setPrefs((previous) => change(previous, changes))
  }, [])
  const follow = useEffectEvent((name: keyof Preferences) =>
    setPrefs((previous) => change(previous, { [name]: read()[name] })),
  )
  useEffect(() => {
    const stopRemote = watchState((key, by) => {
      const name = preferences.find((name) => under + name === key)
      if (name && (by === 'device' || isSetting(name))) follow(name)
    })
    const stopLocal = watchLocalSpelling((key) => {
      if (key === under + 'spelling') follow('spelling')
    })
    return () => {
      stopRemote()
      stopLocal()
    }
  }, [])
  const { shortcuts } = prefs
  useLayoutEffect(() => setShortcuts(shortcuts), [shortcuts])
  return [prefs, update] as const
}
