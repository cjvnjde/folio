import { useEffect, useMemo, useRef, useState } from 'react'
import { ListTree } from 'lucide-react'
import type { Document } from '../api'
import type { EditorRef } from '../editor/types'
import { headings } from '../markdown/headings'
import { PanelHeader } from '../ui/PanelHeader'

/** The headings of a note. It marks the section being read: the caret's while
    the caret is on screen, otherwise the one in the middle of the page. */
export function Outline({
  doc,
  editor,
  open,
  close,
}: {
  doc: Document
  editor: EditorRef
  open: (anchor: string) => void
  close: () => void
}) {
  const sections = useMemo(() => headings(doc.text), [doc.text])
  const [offset, setOffset] = useState(-1)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let frame = 0,
      stop: (() => void) | undefined
    const read = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setOffset(editor.current?.readingOffset() ?? -1))
    }
    // A note that is still loading has no editor yet.
    const attach = () => {
      if (!editor.current) return void (frame = requestAnimationFrame(attach))
      stop = editor.current.watchReading(read)
      read()
    }
    attach()
    return () => {
      cancelAnimationFrame(frame)
      stop?.()
    }
  }, [editor, doc.id])
  const active = sections.findLast((h) => h.from <= offset)
  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [active?.from])
  return (
    <>
      <PanelHeader title="Contents" close={close} />
      <div className="context-body note-navigation" ref={list}>
        {sections.length ? (
          sections.map((h) => (
            <button
              key={h.from}
              aria-current={h === active ? 'location' : undefined}
              style={{ paddingLeft: 8 + (h.level - 1) * 12 }}
              onClick={() => open(h.slug)}
            >
              {h.title}
            </button>
          ))
        ) : (
          <div className="review-empty">
            <ListTree size={23} />
            <strong>No headings yet</strong>
          </div>
        )}
      </div>
    </>
  )
}
