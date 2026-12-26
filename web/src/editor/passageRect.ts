import type { EditorView } from '@codemirror/view'
import { buffer } from './text/buffer'

// The visible part of a block that is taller than the page.
function blockRect(view: EditorView, element: Element) {
  const bounds = element.getBoundingClientRect()
  const edge = view.scrollDOM.getBoundingClientRect().top + 8
  const top = Math.min(bounds.bottom, Math.max(bounds.top, edge))
  return new DOMRect(bounds.left, top, bounds.width, bounds.bottom - top)
}

// Where the text at an offset of the file is on screen, or null when it isn't.
export function passageRect(view: EditorView, offset: number) {
  const source = view.state.field(buffer)
  if (offset < 0 || offset > source.text.length) return null
  const pos = source.cm(offset)
  // CodeMirror treats an entire HTML figure as a single replacement.
  // Multiple pictures in it can have different vertical positions.
  if (/^<img\b/i.test(view.state.sliceDoc(pos, pos + 5)))
    for (const slot of view.contentDOM.querySelectorAll<HTMLElement>('[data-image-offset]')) {
      const host = slot.closest('.folio-rendered, .folio-inline-rendered')
      if (!host || slot.closest('.fr-editing')) continue
      if (view.posAtDOM(host) + Number(slot.dataset.imageOffset) === pos) return blockRect(view, slot)
    }
  for (const host of view.contentDOM.querySelectorAll('.folio-rendered'))
    if (view.posAtDOM(host) === pos) return blockRect(view, host)
  const rect = view.coordsAtPos(pos)
  return rect && new DOMRect(rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top)
}
