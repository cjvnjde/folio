import type { Box, Point, Size } from '../../ui/crop'

/** Which part of a picture is in view. */
export interface View extends Point {
  /** How many times larger it is than with all of the picture in view. */
  zoom: number
}
/** What there is to see, and how much room it has. The point of a view is in the middle of that. */
export interface Frame {
  /** All of the picture that is shown, in its pixels. */
  part: Box
  /** Pixels of the page for each one of the picture, while all of it is in view. */
  scale: number
  /** The most that it can cover on the page. */
  room: Size
}

const steps = [1, 2, 3, 4, 6, 8, 12, 16]
const largest = steps.at(-1)!

export const allOf = ({ x, y, width, height }: Box): View => ({
  x: x + width / 2,
  y: y + height / 2,
  zoom: 1,
})

/** The closest view that has nothing beside the picture. */
export function inside({ part, scale, room }: Frame, view: View): View {
  const zoom = Math.max(1, Math.min(largest, view.zoom))
  const place = (at: number, start: number, length: number, space: number) => {
    const half = Math.min(length, space / scale / zoom) / 2
    return Math.max(start + half, Math.min(at, start + length - half))
  }
  return {
    x: place(view.x, part.x, part.width, room.width),
    y: place(view.y, part.y, part.height, room.height),
    zoom,
  }
}

/** The part of the picture that a view shows. It covers more of the page while that has room. */
export function windowOf({ part, scale, room }: Frame, { x, y, zoom }: View): Box {
  const width = Math.min(part.width, room.width / scale / zoom)
  const height = Math.min(part.height, room.height / scale / zoom)
  return { x: x - width / 2, y: y - height / 2, width, height }
}

/** The closest view with all of a box in it, and some room around that. */
export function reveal(frame: Frame, view: View, box: Box): View {
  const shown = windowOf(frame, view)
  const near = 24 / frame.scale / view.zoom
  const move = (from: number, length: number, start: number, size: number) => {
    // What is too large for the view gets into its middle.
    const beside = Math.min(near, (size - length) / 2)
    return Math.min(0, from - beside - start) + Math.max(0, from + length + beside - start - size)
  }
  return inside(frame, {
    ...view,
    x: view.x + move(box.x, box.width, shown.x, shown.width),
    y: view.y + move(box.y, box.height, shown.y, shown.height),
  })
}

/** Zooms around a point of the page, given from the middle. What is at the point stays there. */
export function zoomAt(frame: Frame, view: View, zoom: number, at: Point = { x: 0, y: 0 }): View {
  const next = inside(frame, { ...view, zoom }).zoom
  const change = (1 / view.zoom - 1 / next) / frame.scale
  return inside(frame, { x: view.x + at.x * change, y: view.y + at.y * change, zoom: next })
}

/** The zoom that follows when someone asks for a larger or a smaller picture. */
export const nextZoom = (zoom: number, larger: boolean) =>
  larger
    ? (steps.find((step) => step > zoom * 1.05) ?? largest)
    : (steps.findLast((step) => step < zoom / 1.05) ?? 1)

/** A view on the way from one to another. A point that has the same place in both keeps it. */
export function between(from: View, to: View, t: number): View {
  const zoom = from.zoom * (to.zoom / from.zoom) ** t
  const way = from.zoom === to.zoom ? t : (1 / zoom - 1 / from.zoom) / (1 / to.zoom - 1 / from.zoom)
  return { x: from.x + (to.x - from.x) * way, y: from.y + (to.y - from.y) * way, zoom }
}
