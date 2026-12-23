import { useCallback, useInsertionEffect, useRef } from 'react'

/**
 * A callback that stays the same function and runs the latest version of `run`.
 * For props of memoized components and for functions that are kept across an
 * await. Inside an effect use React's useEffectEvent. Don't call it while
 * rendering: it still has the version of the last render then.
 */
export function useStableCallback<Args extends unknown[], Result>(run: (...args: Args) => Result) {
  const latest = useRef(run)
  useInsertionEffect(() => {
    latest.current = run
  })
  return useCallback((...args: Args) => latest.current(...args), [])
}
