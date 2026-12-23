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
