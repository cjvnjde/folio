import { EditorView, ViewPlugin } from '@codemirror/view'
import { findAgain, matches } from '../../markdown/passages'
import { rectOf } from '../parts/boxes'
import { partMarks } from '../parts/partMarks'
import { markedParts, partMarking, wordsOfParts, type Spot } from '../parts/markedParts'
import { blockBox } from '../selection/selectionTint'
import { cellMarkers, cellsWith, markCells } from '../tables/tableSelection'
import { buffer } from '../text/buffer'
import type { Span } from '../text/textChanges'
import type { EditorProps } from '../types'

// What the chat points at in a note: its words, its drawn blocks and cells, and its pictures.

const pictures = (view: EditorView, file: string) =>
  [...view.contentDOM.querySelectorAll<HTMLElement>('.fr-picture[data-file]')].filter(
    (picture) => picture.dataset.file === file,
  )

/** The part of a picture that shows. A row of them can be scrolled to the side. */
function pictureBox(picture: HTMLElement) {
  const box = picture.querySelector('img')?.getBoundingClientRect()
  const strip = picture.closest('.fr-strip')?.getBoundingClientRect()
  const hidden = !box?.width || (strip && (box.right <= strip.left || box.left >= strip.right))
  return hidden ? undefined : box
}

/** Drawn blocks take the place of their Markdown, so they get a frame. */
function blocks(view: EditorView, { from, to }: Span): Spot[] {
  // The number is at the start of the part. That of one above a table is beside its words, and
  // an empty cell has no words that it could be beside.
  const [cell] = cellsWith(view, (start, end) => (from >= start && from < end ? [{ from, to }] : []))
  const box: DOMRect | undefined = cell?.getClientRects()[0]
  const found: Spot[] = box ? [{ box, look: 'number', first: true }] : []
  for (const host of view.contentDOM.querySelectorAll<HTMLElement>('.folio-rendered')) {
    if (host.parentElement!.closest('.folio-rendered') || host.querySelector('table.fr-grid')) continue
    const at = view.posAtDOM(host)
    if (at >= from && at < to) found.push({ box: blockBox(host), look: 'frame', first: at === from })
  }
  return found
}

const highlights = ['folio-part', 'folio-part-sent', 'folio-part-lit']
function markInCells(view: EditorView) {
  const marked = view.state.field(markedParts)
  const nameOf = ({ part, lit }: ReturnType<typeof wordsOfParts>[number]) =>
    highlights[lit ? 2 : part.sent ? 1 : 0]
  for (const name of highlights)
    markCells(
      view,
      name,
      marked.words.size
        ? (from, to) => wordsOfParts(marked, from, to).filter((words) => nameOf(words) === name)
        : undefined,
    )
}

export const noteParts = (props: () => EditorProps) => [
  partMarking({
    has: ({ file, image, page }) => partMarks().note === props().doc.id && (!file || (!!image && !page)),
    find(state, part) {
      if (part.file) return
      const source = state.field(buffer)
      const at = findAgain(source.text, part)
      return matches(source.text, at) ? { from: source.cm(at.from), to: source.cm(at.to) } : undefined
    },
    spots(view, { file, frame }, words) {
      if (!file) return words ? blocks(view, words) : []
      return pictures(view, file).flatMap((picture): Spot[] => {
        const box = pictureBox(picture)
        return box ? [{ box: frame ? rectOf(box, frame) : box, look: 'frame', first: true }] : []
      })
    },
  }),
  cellMarkers.of(markInCells),
  EditorView.updateListener.of(({ view, startState, state }) => {
    if (startState.field(markedParts) !== state.field(markedParts)) markInCells(view)
  }),
  ViewPlugin.define(() => ({ destroy: () => highlights.forEach((name) => CSS.highlights?.delete(name)) })),
]
