import { useCallback, useSyncExternalStore } from 'react'

/** The screen of a phone, where the page is alone. style.css has the same width. */
export const smallScreen = '(max-width: 760px)'

/** Whether a media query matches, now and after it changes. */
export function useMediaQuery(query: string) {
  const watch = useCallback(
    (update: () => void) => {
      const list = matchMedia(query)
      list.addEventListener('change', update)
      return () => list.removeEventListener('change', update)
    },
    [query],
  )
  return useSyncExternalStore(watch, () => matchMedia(query).matches)
}
