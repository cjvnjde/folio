// The part of a picture that is kept. All in pixels of the picture.

export type Point = { x: number; y: number }
export type Size = { width: number; height: number }
export type Box = Point & Size

export const whole = ({ width, height }: Size): Box => ({ x: 0, y: 0, width, height })
export const sameBox = (a: Box, b: Box) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

const between = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value))

/** Moves a box, as far as the picture goes. */
export const moved = (box: Box, by: Point, area: Size): Box => ({
  ...box,
  x: between(box.x + by.x, 0, area.width - box.width),
  y: between(box.y + by.y, 0, area.height - box.height),
})

/** One side of a box after the edge at its start (0) or its end (1) was moved, or none (0.5). */
function side(start: number, length: number, edge: number, by: number, most: number, least: number) {
  const end = start + length
  if (edge === 0) {
    const next = between(start + by, 0, Math.max(0, end - least))
    return { start: next, length: end - next }
  }
  return edge === 1
    ? { start, length: between(length + by, Math.min(least, most - start), most - start) }
    : { start, length }
}

/**
 * Moves a corner or an edge of a box. The handle says which one: 0 is the left or the upper
 * edge, 1 the other one, and 0.5 none of them. The opposite edge stays where it is. With a
 * ratio of width to height, the box keeps that.
 */
export function resized(box: Box, handle: Point, by: Point, area: Size, least: number, ratio?: number): Box {
  const x = side(box.x, box.width, handle.x, by.x, area.width, least)
  const y = side(box.y, box.height, handle.y, by.y, area.height, least)
  if (!ratio) return { x: x.start, y: y.start, width: x.length, height: y.length }
  // How large it can get from the edges that stay. The middle stays when one side only follows.
  const room = (start: number, length: number, edge: number, most: number) =>
    edge === 0 ? start + length : edge === 1 ? most - start : most
  const wanted =
    handle.x === 0.5 ? y.length * ratio : handle.y === 0.5 ? x.length : Math.max(x.length, y.length * ratio)
  const width = Math.min(
    wanted,
    room(box.x, box.width, handle.x, area.width),
    room(box.y, box.height, handle.y, area.height) * ratio,
  )
  const height = width / ratio
  const place = (start: number, length: number, edge: number, next: number, most: number) =>
    edge === 0
      ? start + length - next
      : edge === 1
        ? start
        : between(start + (length - next) / 2, 0, most - next)
  return {
    x: place(box.x, box.width, handle.x, width, area.width),
    y: place(box.y, box.height, handle.y, height, area.height),
    width,
    height,
  }
}

/** The largest box with this ratio of width to height around the middle of another one. */
export function withRatio(box: Box, ratio: number, area: Size): Box {
  // It covers as much as before, as far as the picture allows.
  const width = Math.min(Math.sqrt(box.width * box.height * ratio), area.width, area.height * ratio)
  const height = width / ratio
  return moved(
    { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height },
    { x: 0, y: 0 },
    area,
  )
}

/** The same box in whole pixels, which a picture has. */
export function rounded(box: Box, area: Size): Box {
  const x = Math.round(box.x),
    y = Math.round(box.y)
  return {
    x: Math.min(x, area.width - 1),
    y: Math.min(y, area.height - 1),
    width: between(Math.round(box.x + box.width) - x, 1, area.width - x),
    height: between(Math.round(box.y + box.height) - y, 1, area.height - y),
  }
}
