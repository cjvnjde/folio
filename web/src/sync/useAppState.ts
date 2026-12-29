import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import { keepState, readState, watchState } from './appState'

/**
 * A part of the app that is the same on all devices, such as what the sidebar shows. It
 * follows the other devices, while another tab of this browser keeps its own. Without a
 * value, nothing is kept.
 */
export function useAppState<T>(key: string, parse: (kept: unknown) => T) {
  const read = () => ({ key, value: parse(readState(key)) })
  const [state, setState] = useState(read)
  const shown = state.key === key ? state : read()
  if (shown !== state) setState(shown)
  const follow = useEffectEvent(() => setState(read()))
  useEffect(
    () =>
      watchState((changed, by) => {
        if (changed === key && by === 'device') follow()
      }),
    [key],
  )
  const change = useCallback(
    (value: T) => {
      setState({ key, value })
      keepState(key, value)
    },
    [key],
  )
  return [shown.value, change] as const
}
