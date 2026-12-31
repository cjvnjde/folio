import { useLayoutEffect, useState } from 'react'
import type { SelectionRange } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { formatSelection } from '../../editor/typing/format'
import { FormatButtons } from '../../editor/typing/FormatButtons'
import { TextMenu } from '../../editor/insert/TextMenu'
import type { Format } from '../../editor/types'

/** Styles for the selected text of a prompt, floating beside it. */
export function PromptToolbar({
  view,
  selection,
  onMenu,
}: {
  view: EditorView
  selection: SelectionRange
  onMenu?: (open: boolean) => void
}) {
  const [point, place] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    place(null)
    const field = view.dom.closest<HTMLElement>('.ai-controls')!
    function position() {
      const rect = view.coordsAtPos(selection.head)
      const box = field.getBoundingClientRect()
      if (!rect || rect.top > box.bottom || rect.bottom < box.top) return place(null)
      // What is above the column of comments would cut it off.
      const top = (view.dom.closest('.ai-margin')?.getBoundingClientRect().top ?? 0) + 50
      place({ left: rect.left - box.left, top: (rect.top > top ? rect.top - 45 : rect.bottom + 6) - box.top })
    }
    const observer = new ResizeObserver(position)
    const timer = window.setTimeout(() => {
      observer.observe(field)
      view.scrollDOM.addEventListener('scroll', position)
    }, 150)
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
      view.scrollDOM.removeEventListener('scroll', position)
    }
  }, [selection, view])
  if (!point) return null
  function format(kind: Format) {
    view.dispatch(formatSelection(view.state, kind))
    view.focus()
  }
  return (
    <div
      className="ai-toolbar row"
      role="group"
      aria-label="Prompt formatting"
      style={{ top: point.top, left: `clamp(min(50%, 88px), ${point.left}px, max(50%, 100% - 88px))` }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <TextMenu editor={{ current: { format, focus: () => view.focus() } }} onOpenChange={onMenu} />
      <span className="ai-divider" />
      <FormatButtons kinds={['bold', 'italic', 'link']} format={format} />
    </div>
  )
}
