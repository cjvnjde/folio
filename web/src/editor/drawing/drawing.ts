// The marks that can be drawn on a picture. The drawing tools and the
// assistant share them, so either can change what the other drew.
import {
  Ellipse,
  FabricImage,
  IText,
  Path,
  Point,
  Rect,
  StaticCanvas,
  util,
  type FabricObject,
  type TSimplePathData,
} from 'fabric'
import type { Drawing, Entry, Mark, PlacedMark } from '../../api'
import { embed, extract } from './drawingFile'

export type Position = { x: number; y: number }
export type Objects = Record<string, unknown>[]

export const colors = [
  ['#e5383b', 'Red'],
  ['#f77f00', 'Orange'],
  ['#ffd60a', 'Yellow'],
  ['#2a9d4b', 'Green'],
  ['#2f7fe0', 'Blue'],
  ['#9b5de5', 'Purple'],
  ['#111111', 'Black'],
  ['#ffffff', 'White'],
]
export const sizes = [
  ['Thin', 1.5],
  ['Medium', 3],
  ['Thick', 6],
] as const
// Highlighter strokes are wider and let the picture show through.
export const highlighter = { opacity: 0.4, widen: 4 }
// Line widths grow with the picture, so they look alike on any size.
export const unitOf = (image: { naturalWidth: number; naturalHeight: number }) =>
  Math.max(1, Math.max(image.naturalWidth, image.naturalHeight) / 500)

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
export function rgba(hex: string, alpha: number) {
  const [r, g, b] = channels(hex)
  return `rgba(${r},${g},${b},${alpha})`
}
// A contrasting outline keeps text readable on any background.
function outline(hex: string) {
  const [r, g, b] = channels(hex)
  return r * 0.299 + g * 0.587 + b * 0.114 > 150 ? 'rgba(0,0,0,0.75)' : 'rgba(255,255,255,0.85)'
}
export const textStyle = (color: string, width: number) => ({
  fill: color,
  fontSize: width * 5,
  fontFamily: 'system-ui, sans-serif',
  fontWeight: 600,
  stroke: outline(color),
  strokeWidth: width * 0.9,
  strokeLineJoin: 'round' as const,
  paintFirst: 'stroke' as const,
})

const stroke = (color: string, width: number) => ({
  stroke: color,
  strokeWidth: width,
  fill: 'transparent',
  strokeLineCap: 'round' as const,
  strokeLineJoin: 'round' as const,
  strokeUniform: true,
})
export function line(from: Position, to: Position, color: string, width: number) {
  return new Path(`M ${from.x} ${from.y} L ${to.x} ${to.y}`, stroke(color, width))
}
// A shaft that stops under a filled head, so its round cap never shows.
export function arrow(from: Position, to: Position, color: string, width: number) {
  const angle = Math.atan2(to.y - from.y, to.x - from.x)
  const head = Math.max(10, width * 4)
  const back = Math.min(Math.hypot(to.x - from.x, to.y - from.y), head * 0.8)
  const wing = (side: number) =>
    `${to.x - head * Math.cos(angle + side)} ${to.y - head * Math.sin(angle + side)}`
  const d =
    `M ${from.x} ${from.y} L ${to.x - Math.cos(angle) * back} ${to.y - Math.sin(angle) * back} ` +
    `M ${to.x} ${to.y} L ${wing(-0.45)} L ${wing(0.45)} Z`
  return new Path(d, { ...stroke(color, width), fill: color })
}
// A rectangle or ellipse between two opposite corners.
export function frame(kind: 'rect' | 'ellipse', from: Position, to: Position) {
  const width = Math.abs(to.x - from.x),
    height = Math.abs(to.y - from.y)
  const corner = { left: Math.min(from.x, to.x), top: Math.min(from.y, to.y) }
  return kind === 'rect' ? { ...corner, width, height } : { ...corner, rx: width / 2, ry: height / 2 }
}
export function box(kind: 'rect' | 'ellipse', from: Position, to: Position, color: string, width: number) {
  const options = {
    ...stroke(color, width),
    ...frame(kind, from, to),
    originX: 'left' as const,
    originY: 'top' as const,
  }
  return kind === 'rect' ? new Rect(options) : new Ellipse(options)
}
export function label(text: string, at: Position, color: string, width: number) {
  return new IText(text, {
    left: at.x,
    top: at.y,
    originX: 'left',
    originY: 'top',
    ...textStyle(color, width),
  })
}

export interface Picture {
  // The picture under the drawing: the original when the link already
  // points to a saved drawing whose original is still in the vault.
  base: Entry
  image: HTMLImageElement
  // An object URL. Whoever opens the picture revokes it.
  url: string
  objects: Objects
  annotated: boolean
  lost: boolean
}

export async function openPicture(
  entry: Entry,
  entries: Entry[],
  assetURL: (id: string) => Promise<string>,
  signal: AbortSignal,
): Promise<Picture> {
  async function blobOf(id: string) {
    const response = await fetch(await assetURL(id), { signal })
    if (!response.ok) throw new Error('The picture could not be loaded.')
    return response.blob()
  }
  const linked = await blobOf(entry.id)
  const data = extract(new Uint8Array(await linked.arrayBuffer()))
  const live = (item?: Entry) => (item && item.kind === 'asset' && !item.deleted ? item : undefined)
  const source = data
    ? (live(entries.find((item) => item.id === data.original.id)) ??
      live(entries.find((item) => item.path === data.original.path)))
    : undefined
  const annotated = !!source && source.id !== entry.id
  const url = URL.createObjectURL(annotated ? await blobOf(source.id) : linked)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    signal.throwIfAborted()
    return {
      base: annotated ? source : entry,
      image,
      url,
      objects: annotated ? data!.objects : [],
      annotated,
      lost: !!data && !annotated,
    }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

// Render at the picture's own size and keep the marks inside the file.
export async function renderPicture({ image, base }: Picture, objects: Objects) {
  const output = new StaticCanvas(undefined, {
    width: image.naturalWidth,
    height: image.naturalHeight,
    enableRetinaScaling: false,
    renderOnAddRemove: false,
  })
  try {
    output.backgroundImage = new FabricImage(image, { originX: 'left', originY: 'top', left: 0, top: 0 })
    output.add(...(await util.enlivenObjects<FabricObject>(objects)))
    const element = output.toCanvasElement(1)
    const jpeg = /\.jpe?g$/i.test(base.path)
    const type = jpeg ? 'image/jpeg' : 'image/png'
    const blob = await new Promise<Blob | null>((done) => element.toBlob(done, type, 0.92))
    if (!blob) throw new Error('The picture could not be encoded.')
    const bytes = embed(new Uint8Array(await blob.arrayBuffer()), {
      version: 1,
      original: { id: base.id, path: base.path },
      objects,
    })
    const name = base.path.slice(base.path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '')
    return new File([bytes as Uint8Array<ArrayBuffer>], `${name}-drawing.${jpeg ? 'jpg' : 'png'}`, { type })
  } finally {
    void output.dispose()
  }
}

// The assistant places marks on a grid from 0 to 1000 along each side.
const grid = 1000
type Size = { naturalWidth: number; naturalHeight: number }

// The center of a box that sits right behind the tail of an arrow.
export function behind(tail: Position, tip: Position, width: number, height: number, gap: number): Position {
  const length = Math.hypot(tip.x - tail.x, tip.y - tail.y)
  const x = (tip.x - tail.x) / length,
    y = (tip.y - tail.y) / length
  // How far the box reaches from its center towards the tail.
  const reach = Math.min(width / 2 / Math.abs(x), height / 2 / Math.abs(y))
  return { x: tail.x - x * (reach + gap), y: tail.y - y * (reach + gap) }
}
// Keep a label near an edge readable.
function keepInside(object: FabricObject, image: Size) {
  const { left, top, width, height } = object.getBoundingRect()
  object.set({
    left: object.left - Math.max(0, left + width - image.naturalWidth) - Math.min(0, left),
    top: object.top - Math.max(0, top + height - image.naturalHeight) - Math.min(0, top),
  })
}

function create({ kind, color, size, points, text }: Mark, image: Size): FabricObject[] {
  const [a, b] = points.map(({ x, y }) => ({
    x: (x / grid) * image.naturalWidth,
    y: (y / grid) * image.naturalHeight,
  }))
  const hex = colors.find(([, name]) => name.toLowerCase() === color)?.[0] ?? colors[0][0]
  const width = (sizes.find(([name]) => name.toLowerCase() === size) ?? sizes[1])[1] * unitOf(image)
  switch (kind) {
    case 'line':
      return [line(a, b, hex, width)]
    case 'arrow': {
      const shaft = arrow(a, b, hex, width)
      if (!text?.trim()) return [shaft]
      const object = label(text, a, hex, width)
      const box = object.getBoundingRect()
      const center = behind(a, b, box.width, box.height, width * 2)
      object.set({ left: center.x - box.width / 2, top: center.y - box.height / 2 })
      keepInside(object, image)
      return [shaft, object]
    }
    case 'rect':
    case 'ellipse':
      return [box(kind, a, b, hex, width)]
    case 'text': {
      const object = label(text ?? '', a, hex, width)
      keepInside(object, image)
      return [object]
    }
    default: {
      const path: TSimplePathData = util.getSmoothPathFromPoints(
        points.map(
          ({ x, y }) => new Point((x / grid) * image.naturalWidth, (y / grid) * image.naturalHeight),
        ),
      )
      const wide = kind === 'highlighter'
      return [
        new Path(path, {
          ...stroke(hex, wide ? width * highlighter.widen : width),
          opacity: wide ? highlighter.opacity : 1,
        }),
      ]
    }
  }
}

function kindOf(object: FabricObject): Mark['kind'] {
  if (object instanceof IText) return 'text'
  if (object instanceof Rect) return 'rect'
  if (object instanceof Ellipse) return 'ellipse'
  if (object.opacity < 1) return 'highlighter'
  if (object.fill && object.fill !== 'transparent') return 'arrow'
  return object instanceof Path && object.path.length === 2 ? 'line' : 'pen'
}

// Describe saved marks to the assistant. Their number is their ID.
export async function describe(objects: Objects, image: Size): Promise<PlacedMark[]> {
  return (await util.enlivenObjects<FabricObject>(objects)).map((object, index) => {
    const { left, top, width, height } = object.getBoundingRect()
    const x = (value: number) => Math.round((value / image.naturalWidth) * grid)
    const y = (value: number) => Math.round((value / image.naturalHeight) * grid)
    const hex = object instanceof IText ? object.fill : object.stroke
    return {
      id: index + 1,
      kind: kindOf(object),
      color: colors.find(([value]) => value === hex)?.[1].toLowerCase() ?? '',
      from: { x: x(left), y: y(top) },
      to: { x: x(left + width), y: y(top + height) },
      ...(object instanceof IText && { text: object.text.slice(0, 200) }),
    }
  })
}

// Leave out the marks the assistant removed and add the ones it drew.
export function change(objects: Objects, { marks, remove = [] }: Drawing, image: Size): Objects {
  if (remove.some((id) => !objects[id - 1])) throw new Error('The drawing changed. Try again.')
  return [
    ...objects.filter((_, index) => !remove.includes(index + 1)),
    ...marks.flatMap((mark) => create(mark, image)).map((object) => object.toObject()),
  ]
}
