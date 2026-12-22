import { useLayoutEffect, useState } from 'react'

// Keep what was open mounted, along with its portals, until it has faded or
// slid away. A quick reopen cancels the removal and reverses the transition.
export function useExit<T>(open: T | null) {
  const [last, retain] = useState(open)
  const [element, ref] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    // Moving the open note to Trash removes its panel right away.
    if (open !== null || !element?.isConnected) return retain(open)
    // The workspace moves the floating panels along with the page.
    const transitions = [element, element.parentElement!].flatMap((el) => el.getAnimations())
    if (!transitions.length) return retain(null)
    let cancelled = false
    void Promise.allSettled(transitions.map((t) => t.finished)).then(() => {
      if (!cancelled) retain(null)
    })
    return () => {
      cancelled = true
    }
  }, [open, element])
  return { shown: open ?? last, element, ref, inert: open === null }
}
