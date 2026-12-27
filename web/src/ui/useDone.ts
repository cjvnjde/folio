import { useEffect, useRef, useState } from 'react'

/** Whether a button shows for a moment that it did its work, and what starts that moment. */
export function useDone() {
  const [done, setDone] = useState(false)
  const timer = useRef<number>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  function show() {
    setDone(true)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setDone(false), 1500)
  }
  return [done, show] as const
}
