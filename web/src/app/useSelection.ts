import { useCallback, useLayoutEffect, useState } from 'react'
import type { SourceRange } from '../markdown/passages'

/** The text that is selected in the open note, and where it is on the screen. */
export function useSelection(noteId: string | undefined) {
  const [range, setRange] = useState<SourceRange | null>(null)
  const [rect, setRect] = useState<DOMRect | null>(null)
  const onSelection = useCallback((range: SourceRange | null, rect: DOMRect | null) => {
    setRange(range)
    setRect(rect)
  }, [])
  useLayoutEffect(() => onSelection(null, null), [noteId, onSelection])
  return { selection: range, rect, onSelection }
}
