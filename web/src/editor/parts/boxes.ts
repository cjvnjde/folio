import type { Frame } from '../../api'

// Where something is on a page or a picture, in percent of it. It stays right at each size.

interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

const round = (value: number) => Math.round(value * 100) / 100

/** A place on the screen as a part of something there. */
export function boxIn(area: DOMRect, { left, top, right, bottom }: Rect): Frame {
  const x = ((left - area.left) / area.width) * 100
  const y = ((top - area.top) / area.height) * 100
  return {
    x: round(x),
    y: round(y),
    width: round(((right - left) / area.width) * 100),
    height: round(((bottom - top) / area.height) * 100),
  }
}
export const rectOf = (area: DOMRect, { x, y, width, height }: Frame) =>
  new DOMRect(
    area.left + (x / 100) * area.width,
    area.top + (y / 100) * area.height,
    (width / 100) * area.width,
    (height / 100) * area.height,
  )

/** Whether nothing of a place is outside the other one, or almost nothing. */
export const isInside = (inner: Frame, outer: Frame, spare = 0.3) =>
  inner.x >= outer.x - spare &&
  inner.y >= outer.y - spare &&
  inner.x + inner.width <= outer.x + outer.width + spare &&
  inner.y + inner.height <= outer.y + outer.height + spare

interface Line extends Rect {
  /** Which of the pieces came first. */
  at: number
}

/**
 * One box for each line of some words, in the order of the text. The pieces of a line can lie on
 * each other, and would show darker there.
 */
export function lineBoxes(rects: Iterable<Rect>) {
  const lines: Line[] = []
  const pieces = [...rects].map(({ left, top, right, bottom }, at) => ({ left, top, right, bottom, at }))
  for (const piece of pieces.toSorted((a, b) => a.left - b.left)) {
    const height = piece.bottom - piece.top
    if (height <= 0 || piece.right <= piece.left) continue
    const line = lines.find((line) => {
      const shared = Math.min(line.bottom, piece.bottom) - Math.max(line.top, piece.top)
      // Two columns stay apart.
      return shared > Math.min(height, line.bottom - line.top) / 2 && piece.left - line.right < height
    })
    if (!line) lines.push(piece)
    else {
      line.top = Math.min(line.top, piece.top)
      line.right = Math.max(line.right, piece.right)
      line.bottom = Math.max(line.bottom, piece.bottom)
      line.at = Math.min(line.at, piece.at)
    }
  }
  return lines.toSorted((a, b) => a.at - b.at)
}

/** Puts an element there. */
export function place(element: HTMLElement, { x, y, width, height }: Frame) {
  Object.assign(element.style, { left: `${x}%`, top: `${y}%`, width: `${width}%`, height: `${height}%` })
}
