import { useEffect, useEffectEvent, useState, type DOMAttributes, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { Passage } from '../api'
import { excerpt } from '../markdown/plain'
import type { Vault } from '../sync/types'
import { whileResting } from '../ui/rest'
import { PartCard } from './PartCard'
import { partAt } from './parts'

interface Preview {
  text: string
  /** Shows this part, and not a text. */
  part?: Passage
  left: number
  top: number
  above: boolean
  /** A file chip in the prompt was clicked. It stays until the focus leaves the chip. */
  pinned: boolean
}

/**
 * Shows what a file or a part in the chat refers to while the mouse rests on it or it is
 * focused. Other elements than those of a part carry the text to show in `data-preview`.
 */
export function useReferencePreview(root: RefObject<HTMLElement | null>, vault: Vault) {
  const { entries, read } = vault
  const [preview, setPreview] = useState<Preview | null>(null)
  const hide = () => setPreview(null)

  function show(target: EventTarget) {
    const token =
      target instanceof Element &&
      target.closest<HTMLElement>(
        '[data-part], .ai-mention, .ai-server, :is(.ai-markdown, .ai-did) a[data-preview]:not(.source-label)',
      )
    const part = partAt(target)
    if (!token || !(part || token.dataset.preview)) return
    const pinned = token.matches('button.ai-mention:focus')
    if (preview?.pinned && !pinned) return
    const box = token.getBoundingClientRect()
    const above = pinned ? box.top > innerHeight - box.bottom : box.top > 180
    const margin = Math.min(165, innerWidth * 0.45) + 6
    const next: Preview = {
      text: token.dataset.preview ?? '',
      part,
      pinned,
      left: Math.max(margin, Math.min(innerWidth - margin, box.left + box.width / 2)),
      top: above ? box.top - 7 : box.bottom + 7,
      above,
    }
    setPreview(next)
    if (part) return
    const note = entries.find((e) => !e.deleted && e.kind === 'note' && e.path === next.text)
    if (!note) return
    void read(note.id).then(
      ({ text }) =>
        setPreview((current) =>
          current === next ? { ...next, text: next.text + '\n' + excerpt(text) } : current,
        ),
      // The path alone is still a useful preview.
      () => {},
    )
  }

  const rest = useEffectEvent((target: Element, shown: AbortSignal) => {
    show(target)
    shown.addEventListener('abort', () => setPreview((current) => (current?.pinned ? current : null)), {
      once: true,
    })
  })
  useEffect(() => {
    const ends = new AbortController()
    whileResting(root.current!, ({ target }, shown) => rest(target, shown), ends.signal)
    return () => ends.abort()
  }, [root])
  const events: DOMAttributes<HTMLElement> = {
    onFocusCapture: (event) => show(event.target),
    onBlurCapture: hide,
    onScrollCapture(event) {
      if (event.currentTarget.contains(event.target as Node)) hide()
    },
  }
  const card =
    preview &&
    createPortal(
      <div
        className="ai-reference-preview"
        data-pinned={preview.pinned || undefined}
        onMouseDown={(event) => event.preventDefault()}
        role="tooltip"
        style={{
          left: preview.left,
          top: preview.top,
          transform: preview.above ? 'translate(-50%,-100%)' : 'translateX(-50%)',
        }}
      >
        {preview.part ? <PartCard part={preview.part} vault={vault} /> : preview.text}
      </div>,
      document.body,
    )
  return { card, events, show, hide }
}
