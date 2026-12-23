import { useCallback, useInsertionEffect, useRef, useState } from 'react'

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

/** The same for several callbacks that go around together. */
export function useStableCallbacks<T extends { [name in keyof T]: (...args: never[]) => unknown }>(
  callbacks: T,
): T {
  const latest = useRef(callbacks)
  useInsertionEffect(() => {
    latest.current = callbacks
  })
  const [stable] = useState(() => {
    const names = Object.keys(callbacks) as (keyof T)[]
    const call =
      (name: keyof T) =>
      (...args: never[]) =>
        latest.current[name](...args)
    return Object.fromEntries(names.map((name) => [name, call(name)])) as T
  })
  return stable
}
