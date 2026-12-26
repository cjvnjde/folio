import { EditorView } from '@codemirror/view'
import { buffer } from './text/buffer'

// Panels that follow the reading position, such as the outline.
const readers = new WeakMap<EditorView, Set<() => void>>()

export const readingPosition = EditorView.updateListener.of((update) => {
  if (update.selectionSet || update.docChanged || update.geometryChanged)
    readers.get(update.view)?.forEach((read) => read())
})

export function watchReading(view: EditorView, update: () => void) {
  const listeners = readers.get(view) ?? new Set()
  readers.set(view, listeners)
  listeners.add(update)
  view.scrollDOM.addEventListener('scroll', update, { passive: true })
  return () => {
    listeners.delete(update)
    view.scrollDOM.removeEventListener('scroll', update)
  }
}

// The caret while it is on screen, else the middle of the visible text.
export function readingOffset(view: EditorView) {
  const { head } = view.state.selection.main
  const bounds = view.scrollDOM.getBoundingClientRect()
  const caret = view.coordsAtPos(head)
  const pos =
    caret && caret.bottom > bounds.top && caret.top < bounds.bottom
      ? head
      : view.lineBlockAtHeight((bounds.top + bounds.bottom) / 2 - view.documentTop).from
  return view.state.field(buffer).raw(pos)
}
