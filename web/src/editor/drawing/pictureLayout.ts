import { rounded, sameBox, whole, type Box, type Point, type Size } from '../../ui/crop'

/** What is shown of a picture: it is mirrored first, then turned, and cropped at the end. */
export interface Layout {
  /** How often it is turned to the right by 90°. */
  turn: number
  mirror: boolean
  /** The part that is kept, in pixels of the turned picture. */
  crop?: Box
  /** How many pixels wide the saved picture is, if that is less than the part has. */
  width?: number
}
export const asIs: Layout = { turn: 0, mirror: false }

export const isAsIs = ({ turn, mirror, crop, width }: Layout) => !turn && !mirror && !crop && !width

/** The size of the whole picture after it is turned. */
export const turnedSize = ({ width, height }: Size, { turn }: Layout): Size =>
  turn % 2 ? { width: height, height: width } : { width, height }

/** The part of the turned picture that is shown. */
export const shownPart = (size: Size, layout: Layout): Box => layout.crop ?? whole(turnedSize(size, layout))

/** A layout without what makes no difference. `size` is the one of the original. */
export function tidy(size: Size, { turn, mirror, crop, width }: Layout): Layout {
  const area = turnedSize(size, { turn, mirror })
  const part = crop && rounded(crop, area)
  const cropped = part && !sameBox(part, whole(area))
  const most = (cropped ? part : area).width
  return {
    turn,
    mirror,
    ...(cropped && { crop: part }),
    ...(width && Math.round(width) < most && { width: Math.max(1, Math.round(width)) }),
  }
}

/** What happens to all points of a picture, and to the marks and the crop on it. */
export interface Flip {
  layout: Layout
  point: (point: Point) => Point
  angle: (angle: number) => number
  mirrors: boolean
}

function flip(size: Size, layout: Layout, change: Partial<Layout>, point: Flip['point']): Layout {
  const next = { ...layout, ...change }
  const { crop, width } = layout
  if (crop) {
    const a = point(crop),
      b = point({ x: crop.x + crop.width, y: crop.y + crop.height })
    next.crop = {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.abs(a.x - b.x),
      height: Math.abs(a.y - b.y),
    }
  }
  // It is saved as large as before, also when it lies on its side now.
  if (width) next.width = (width * shownPart(size, next).width) / shownPart(size, layout).width
  return tidy(size, next)
}

/** Turns what is shown to the right by 90°. */
export function turnRight(size: Size, layout: Layout): Flip {
  const { height } = turnedSize(size, layout)
  const point = ({ x, y }: Point) => ({ x: height - y, y: x })
  return {
    layout: flip(size, layout, { turn: (layout.turn + 1) % 4 }, point),
    point,
    angle: (angle) => (angle + 90) % 360,
    mirrors: false,
  }
}

/** Swaps the left and the right side of what is shown. */
export function mirror(size: Size, layout: Layout): Flip {
  const { width } = turnedSize(size, layout)
  const point = ({ x, y }: Point) => ({ x: width - x, y })
  return {
    layout: flip(size, layout, { turn: (4 - layout.turn) % 4, mirror: !layout.mirror }, point),
    point,
    angle: (angle) => (360 - angle) % 360,
    mirrors: true,
  }
}

/** Reads a layout from a file. Undefined if it is not one. */
export function readLayout(value: unknown): Layout | undefined {
  if (!value || typeof value !== 'object') return
  const { turn, mirror, crop, width } = value as Layout
  const good = (...values: unknown[]) => values.every((one) => Number.isFinite(one) && (one as number) >= 0)
  if (![0, 1, 2, 3].includes(turn) || typeof mirror !== 'boolean') return
  if (width !== undefined && !good(width)) return
  if (crop === undefined) return { turn, mirror, width }
  if (!crop || !good(crop.x, crop.y, crop.width, crop.height)) return
  return { turn, mirror, width, crop: { x: crop.x, y: crop.y, width: crop.width, height: crop.height } }
}
