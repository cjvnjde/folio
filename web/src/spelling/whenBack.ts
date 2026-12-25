/**
 * Calls back when the server can probably be reached again, and when someone returns to this
 * page. It ends with the returned function.
 */
export function whenBack(back: () => void) {
  const events = new AbortController()
  const { signal } = events
  const look = () => {
    if (!document.hidden) back()
  }
  window.addEventListener('online', look, { signal })
  document.addEventListener('visibilitychange', look, { signal })
  return () => events.abort()
}
