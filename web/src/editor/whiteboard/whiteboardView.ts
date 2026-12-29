// Which part of a drawing is in view. The canvas has no edges, so this is the point of the
// drawing in the middle of the window, and how large it shows.

export interface View {
  x: number
  y: number
  zoom: number
}
export interface Box {
  x: number
  y: number
  width: number
  height: number
}
export interface Drawn extends Box {
  svg: SVGSVGElement
}
type Size = Pick<Box, 'width' | 'height'>

const smallest = 0.1
const largest = 4

/** Zooms around a point of the window, given from its middle. What is at the point stays there. */
export function zoomAt(view: View, factor: number, at: { x: number; y: number }): View {
  const zoom = Math.max(
    Math.min(smallest, view.zoom),
    Math.min(view.zoom * factor, Math.max(largest, view.zoom)),
  )
  const change = 1 / view.zoom - 1 / zoom
  return { x: view.x + at.x * change, y: view.y + at.y * change, zoom }
}

/** How much a turn of the wheel zooms. A pinch on a trackpad comes in small steps, a mouse in large ones. */
export const wheelZoom = (delta: number) => 2 ** (-Math.max(-12, Math.min(delta, 12)) / 50)

/** Shows all of a small drawing in the middle, and a larger one from its top left corner. */
export function firstView(drawing: Box, room: Size): View {
  const middle = (start: number, length: number, space: number) =>
    start + Math.min(length, Math.max(space, 0)) / 2
  return {
    x: middle(drawing.x, drawing.width, room.width),
    y: middle(drawing.y, drawing.height, room.height),
    zoom: 1,
  }
}

/** Shows all of a drawing, however large it is. A small one doesn't grow. */
export function wholeView({ x, y, width, height }: Box, room: Size): View {
  const fit = (length: number, space: number) => Math.max(space - 2 * margin, 1) / Math.max(length, 1)
  return {
    x: x + width / 2,
    y: y + height / 2,
    zoom: Math.min(1, fit(width, room.width), fit(height, room.height)),
  }
}

/** Shows all of a drawing on a page of its own, clear of the header and of the tools below it. */
export function pageView(drawing: Box, { width, height }: Size): View {
  const top = width > narrow ? 64 : 110
  const view = wholeView(drawing, { width, height: height - top })
  return { ...view, y: view.y - top / 2 / view.zoom }
}
// Where the tools get a row of their own, see parts/fullView.css.
const narrow = 860

/** The closest view that shows all of a small drawing, and nothing but the drawing of a larger one. */
export function bringInView(view: View, drawing: Box, room: Size): View {
  const { zoom } = view
  const clamp = (value: number, start: number, length: number, space: number) => {
    const half = Math.max(space / 2 - margin, 0) / zoom
    const [low, high] = [start + half, start + length - half].sort((a, b) => a - b)
    return Math.max(low, Math.min(value, high))
  }
  return {
    x: clamp(view.x, drawing.x, drawing.width, room.width),
    y: clamp(view.y, drawing.y, drawing.height, room.height),
    zoom,
  }
}
const margin = 16

// So much of the drawing always stays in view, in pixels.
const least = 48

/** The closest view that still shows some of the drawing. */
export function keepInView(view: View, drawing: Box, room: Size): View {
  const { zoom } = view
  const clamp = (value: number, start: number, length: number, space: number) => {
    const reach = space / 2 / zoom - Math.min(least / zoom, length / 2, space / 2 / zoom)
    return Math.max(start - reach, Math.min(value, start + length + reach))
  }
  return {
    x: clamp(view.x, drawing.x, drawing.width, room.width),
    y: clamp(view.y, drawing.y, drawing.height, room.height),
    zoom,
  }
}
