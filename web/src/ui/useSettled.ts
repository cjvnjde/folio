import { useEffect, useState } from 'react'

/** The last value that stayed for this many milliseconds, so what passes by is left out. */
export function useSettled<T>(value: T, ms: number) {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return settled
}
