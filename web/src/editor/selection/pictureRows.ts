import type { EditorView } from '@codemirror/view'
import type { Picture } from '../media/gallery'
import { rowAt } from './mediaMoves'

// The pictures of a note as rows that take others: a gallery, or a single picture that would
// become one. What is measured here is the note as it is, and not the room that is made in it
// meanwhile. So a place only depends on the pointer, and nothing jumps back and forth.

/** Where a picture is: across from the left end of its row, and down from the top of its lines. */
export interface Box {
  left: number
  right: number
  top: number
  bottom: number
}

export interface Row {
  /** The element that shows the pictures, and the one of the whole line. */
  host: HTMLElement
  line: HTMLElement
  /** The number of its line in the note. */
  number: number
  pictures: Picture[]
  /** The part of a gallery that scrolls. */
  strip: HTMLElement | null
}

// How much of a picture is for the places above and below it: a part of its height, and at most
// this many pixels.
const EDGE = 0.15
const MOST = 44

/**
 * The place for something at a point in a row: the index of the picture that it goes in front of,
 * or the number of pictures at the end. Near its upper and lower edge it goes above or below.
 */
export function placeIn(boxes: readonly Box[], x: number, y: number): number | 'above' | 'below' {
  const top = Math.min(...boxes.map((box) => box.top)),
    bottom = Math.max(...boxes.map((box) => box.bottom))
  const edge = Math.min(EDGE * (bottom - top), MOST)
  if (y < top + edge) return 'above'
  if (y > bottom - edge) return 'below'
  const next = boxes.findIndex(({ left, right }) => x < (left + right) / 2)
  return next < 0 ? boxes.length : next
}

/** What shows the lines of a note, by the first position that each has. */
const childAt = (view: EditorView, pos: number) => {
  const { node, offset } = view.domAtPos(pos)
  const child = node === view.contentDOM ? node.childNodes[offset] : node
  const element = child instanceof HTMLElement ? child : child?.parentElement
  return element?.closest<HTMLElement>('.cm-content > *')
}

const hosts = '.folio-rendered, .folio-picture-in-text, .folio-row-in-text'

/** The row of pictures on a line, as far as it is drawn. */
export function rowOn(view: EditorView, number: number): Row | null {
  const { state } = view
  const { from } = state.doc.line(number)
  const pictures = rowAt(state, from)
  const line = pictures && childAt(view, from)
  if (!line) return null
  const host = line.matches(hosts) ? line : line.querySelector<HTMLElement>(hosts)
  // While its Markdown is edited, a picture is only a preview of that. One that is drawn on
  // or cropped stays alone.
  if (!host || host.querySelector('.fr-editing, .picture-editor')) return null
  // A single picture can look like a gallery while there is room beside it.
  const strip = pictures.length > 1 ? host.querySelector<HTMLElement>('.fr-strip') : null
  return { host, line, number, pictures, strip }
}

/** Measures the pictures of rows, once and before a row makes room. */
export class RowBoxes {
  private readonly known = new WeakMap<HTMLElement, Box[]>()

  constructor(private readonly view: EditorView) {}

  of({ host, line, pictures, strip }: Row, changed: boolean) {
    const known = this.known.get(host)
    if (known && (changed || host.getAnimations({ subtree: true }).length)) return known
    const { top } = line.getBoundingClientRect()
    const { left } = this.view.contentDOM.getBoundingClientRect()
    const start = left - (strip?.scrollLeft ?? 0)
    const boxes = Array.from(host.querySelectorAll('.fr-picture'), (picture) => {
      const box = picture.getBoundingClientRect()
      return {
        left: box.left - start,
        right: box.right - start,
        top: box.top - top,
        bottom: box.bottom - top,
      }
    })
    // One of them can still be on its way.
    if (boxes.length !== pictures.length) return null
    this.known.set(host, boxes)
    return boxes
  }

  /** The place in a row for something at a point of the screen. */
  at(row: Row, changed: boolean, x: number, y: number) {
    const boxes = this.of(row, changed)
    if (!boxes) return null
    const { view } = this
    const { left } = view.contentDOM.getBoundingClientRect()
    const { top } = view.lineBlockAt(view.state.doc.line(row.number).from)
    return placeIn(boxes, x - left + (row.strip?.scrollLeft ?? 0), y - view.documentTop - top)
  }
}
