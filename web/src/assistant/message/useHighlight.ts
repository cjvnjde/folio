import { useEffectEvent, useLayoutEffect, type RefObject } from 'react'
import type { EditorHandle } from '../../editor/types'
import type { SourceRange } from '../../markdown/passages'

/**
 * Keeps a passage marked in the note while an input elsewhere has the focus.
 * The editor drops the mark when its text changes, so it is made again.
 */
export function useHighlight(
  editor: RefObject<EditorHandle | null>,
  range: SourceRange | null,
  text: string,
) {
  // The range is often a new object for the same passage.
  const passage = useEffectEvent(() => range)
  useLayoutEffect(() => {
    const active = editor.current
    const marked = passage()
    if (!active || !marked) return
    active.highlightPassages([marked])
    return () => active.highlightPassages([])
  }, [editor, range?.from, range?.to, range?.quote, text])
}
