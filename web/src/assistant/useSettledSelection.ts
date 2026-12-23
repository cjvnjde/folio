import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { SourceRange } from '../markdown/passages'

/**
 * Tells when a selection in the note is finished, so that its actions do not
 * appear while it is still changing, and which one the actions are dismissed for.
 */
export function useSettledSelection(id: string, text: string | undefined, selection: SourceRange | null) {
  const [dragging, drag] = useState(false)
  const [settled, settle] = useState(false)
  const [dismissed, dismiss] = useState<SourceRange | null>(null)
  useEffect(() => {
    const start = (event: PointerEvent) => {
      if (
        event.isPrimary &&
        event.target instanceof Element &&
        event.target.closest('.folio-editor .cm-content')
      ) {
        dismiss(null)
        drag(true)
      }
    }
    const end = () => drag(false)
    document.addEventListener('pointerdown', start, true)
    document.addEventListener('pointerup', end, true)
    document.addEventListener('pointercancel', end, true)
    window.addEventListener('blur', end)
    return () => {
      document.removeEventListener('pointerdown', start, true)
      document.removeEventListener('pointerup', end, true)
      document.removeEventListener('pointercancel', end, true)
      window.removeEventListener('blur', end)
    }
  }, [])

  const { from, to, quote } = selection ?? {}
  const selecting = dragging || from === to
  const last = useRef({ id, text })
  // A new style moves the selected text, not the selection.
  const restyled = useEffectEvent(() => {
    const before = last.current
    last.current = { id, text }
    return settled && !selecting && before.id === id && before.text !== text
  })
  // CodeMirror also reports fresh coordinates on scroll; only debounce range changes.
  useLayoutEffect(() => {
    if (restyled()) return
    settle(false)
    if (selecting) return
    const timer = window.setTimeout(() => settle(true), 180)
    return () => window.clearTimeout(timer)
  }, [id, selecting, from, to, quote])
  useLayoutEffect(() => {
    if (!selection) dismiss(null)
  }, [selection])
  useLayoutEffect(() => dismiss(null), [id])
  return { settled, dismissed, dismiss }
}
