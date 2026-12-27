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

/** A line of the file, and how far below the upper edge of the editor it starts. */
export interface Place {
  at: number
  gap: number
}

/** Where the reader is, or nothing at the top of the note. */
export function placeOf(view: EditorView): Place | undefined {
  if (view.scrollDOM.scrollTop <= 0) return
  const edge = view.scrollDOM.getBoundingClientRect().top - view.documentTop
  // One that starts on screen, because the height of a preview above it can still change.
  const starts = view.viewportLineBlocks.find(
    ({ top }) => top >= edge && top < edge + view.scrollDOM.clientHeight,
  )
  const { from, top } = starts ?? view.lineBlockAtHeight(edge)
  return { at: view.state.field(buffer).raw(from), gap: Math.round(top - edge) }
}

// The upper edge of a line. Once it is drawn, the page knows a new height before the editor does.
function lineTop(view: EditorView, pos: number) {
  if (pos >= view.viewport.from && pos <= view.viewport.to) {
    const { node, offset } = view.domAtPos(pos)
    const line = node === view.contentDOM ? node.childNodes[offset] : node
    const block = line instanceof Element ? line : line?.parentElement
    if (block && block !== view.contentDOM)
      return (block.closest('.cm-line') ?? block).getBoundingClientRect().top
  }
  return view.documentTop + view.lineBlockAt(pos).top
}

// Long enough for the previews on a slow device.
const settling = 3000

/**
 * Scrolls a new editor to a place. The distance from the top of the note can't say where that
 * is: the height of what isn't drawn yet, such as pictures and tables, is only a guess. So the
 * line is held in its place while the previews come, until the reader does something.
 */
export function showPlace(view: EditorView, { at, gap }: Place) {
  const { doc } = view.state
  const source = view.state.field(buffer)
  const pos = source.cm(Math.min(at, source.text.length))
  const life = new AbortController()
  const { signal } = life
  const hold = () => {
    if (view.state.doc !== doc || !view.dom.isConnected) return life.abort()
    const by = lineTop(view, pos) - view.scrollDOM.getBoundingClientRect().top - gap
    if (Math.abs(by) >= 1) view.scrollDOM.scrollTop += by
  }
  hold()
  const sizes = new ResizeObserver(hold)
  sizes.observe(view.contentDOM)
  signal.addEventListener('abort', () => sizes.disconnect())
  for (const act of ['wheel', 'touchstart', 'pointerdown', 'keydown'])
    window.addEventListener(act, () => life.abort(), { signal, capture: true, passive: true })
  setTimeout(() => life.abort(), settling)
}
