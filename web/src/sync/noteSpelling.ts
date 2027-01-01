import { useCallback, useEffect, useState } from 'react'
import { keepState, readState, watchState } from './appState'

const under = 'spelling:'
const globalKey = 'prefs.spelling'

const listeners = new Set<(key: string) => void>()
const notify = (key: string) => {
  for (const heard of listeners) heard(key)
}

/** Whether spell check is on for one note, as kept in app state (default: on). */
export const noteChecksSpelling = (id?: string) => (id ? readState(under + id) !== false : true)

/** Turns spell check on or off for one note, on all devices, without touching its Markdown. */
export function setNoteSpelling(id: string, on: boolean) {
  const key = under + id
  keepState(key, on ? undefined : false)
  notify(key)
}

/** Turns global spell check on or off, on all devices. */
export function setGlobalSpelling(on: boolean) {
  keepState(globalKey, on)
  notify(globalKey)
}

/** Subscribes to same-tab updates made via setGlobalSpelling or setNoteSpelling. */
export function watchLocalSpelling(heard: (key: string) => void) {
  listeners.add(heard)
  return () => {
    listeners.delete(heard)
  }
}

/** Whether spell check is on for this note, synced across tabs and devices. */
export function useNoteSpelling(id?: string) {
  const key = id ? under + id : ''
  const [state, setState] = useState(() => ({ key, on: noteChecksSpelling(id) }))
  const shown = state.key === key ? state : { key, on: noteChecksSpelling(id) }
  if (shown !== state) setState(shown)
  useEffect(() => {
    if (!key) return
    const follow = () => setState({ key, on: noteChecksSpelling(id) })
    const stopRemote = watchState((changed) => {
      if (changed === key) follow()
    })
    const stopLocal = watchLocalSpelling((changed) => {
      if (changed === key) follow()
    })
    return () => {
      stopRemote()
      stopLocal()
    }
  }, [id, key])
  const set = useCallback(
    (on: boolean) => {
      if (id) setNoteSpelling(id, on)
    },
    [id],
  )
  return [shown.on, set] as const
}
