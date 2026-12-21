// Drawings on a picture, kept as shapes in image pixels. A saved copy embeds
// them with a reference to the original file, so the drawing stays editable
// and the original can be shown or restored later.

export type Tool = 'arrow' | 'rect' | 'ellipse' | 'pen' | 'marker' | 'text'
type Point = [number, number]
interface Base {
  color: string
  // Stroke width in image pixels. Text uses it for its size.
  width: number
}
export interface Outline extends Base {
  kind: 'arrow' | 'rect' | 'ellipse'
  from: Point
  to: Point
}
export interface Stroke extends Base {
  kind: 'pen' | 'marker'
  points: Point[]
}
export interface Label extends Base {
  kind: 'text'
  at: Point
  text: string
}
export type Shape = Outline | Stroke | Label
export const isStroke = (shape: Shape): shape is Stroke => shape.kind === 'pen' || shape.kind === 'marker'

export interface Annotations {
  version: 1
  original: { id: string; path: string }
  shapes: Shape[]
}

const keyword = 'folio-annotations'

export const fontSize = (shape: { width: number }) => shape.width * 5
export const font = (shape: { width: number }) => `600 ${fontSize(shape)}px system-ui, sans-serif`

function arrowHead(context: CanvasRenderingContext2D, from: Point, to: Point, width: number) {
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0])
  const size = Math.max(10, width * 4)
  context.beginPath()
  context.moveTo(to[0], to[1])
  context.lineTo(to[0] - size * Math.cos(angle - 0.45), to[1] - size * Math.sin(angle - 0.45))
  context.lineTo(to[0] - size * Math.cos(angle + 0.45), to[1] - size * Math.sin(angle + 0.45))
  context.closePath()
  context.fill()
}

// Where an arrow's shaft ends, so its round cap stays under the head.
function shaftEnd(from: Point, to: Point, width: number): Point {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1])
  const back = Math.min(length, Math.max(10, width * 4) * 0.8)
  return length ? [to[0] - ((to[0] - from[0]) * back) / length, to[1] - ((to[1] - from[1]) * back) / length] : to
}

export function drawShape(context: CanvasRenderingContext2D, shape: Shape) {
  context.save()
  context.strokeStyle = context.fillStyle = shape.color
  context.lineWidth = shape.width
  context.lineCap = context.lineJoin = 'round'
  switch (shape.kind) {
    case 'arrow': {
      const end = shaftEnd(shape.from, shape.to, shape.width)
      context.beginPath()
      context.moveTo(...shape.from)
      context.lineTo(...end)
      context.stroke()
      arrowHead(context, shape.from, shape.to, shape.width)
      break
    }
    case 'rect': {
      const [x, y] = shape.from
      context.strokeRect(x, y, shape.to[0] - x, shape.to[1] - y)
      break
    }
    case 'ellipse': {
      const [x1, y1] = shape.from,
        [x2, y2] = shape.to
      context.beginPath()
      context.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2)
      context.stroke()
      break
    }
    case 'pen':
    case 'marker': {
      if (shape.kind === 'marker') {
        context.globalAlpha = 0.4
        context.lineCap = 'butt'
      }
      const [first, ...rest] = shape.points
      context.beginPath()
      context.moveTo(...first)
      if (!rest.length) context.lineTo(first[0] + 0.01, first[1])
      // Curve through midpoints for a smooth line.
      for (let i = 0; i < rest.length - 1; i++)
        context.quadraticCurveTo(rest[i][0], rest[i][1], (rest[i][0] + rest[i + 1][0]) / 2, (rest[i][1] + rest[i + 1][1]) / 2)
      if (rest.length) context.lineTo(...rest[rest.length - 1])
      context.stroke()
      break
    }
    case 'text': {
      context.font = font(shape)
      context.textBaseline = 'top'
      // A contrasting outline keeps text readable on any background.
      context.lineWidth = Math.max(2, shape.width * 0.9)
      context.strokeStyle = isLight(shape.color) ? 'rgba(0,0,0,0.75)' : 'rgba(255,255,255,0.85)'
      shape.text.split('\n').forEach((line, index) => {
        const y = shape.at[1] + index * fontSize(shape) * 1.2
        context.strokeText(line, shape.at[0], y)
        context.fillText(line, shape.at[0], y)
      })
      break
    }
  }
  context.restore()
}

function isLight(color: string) {
  const hex = /^#([0-9a-f]{6})$/i.exec(color)?.[1]
  if (!hex) return false
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return r * 0.299 + g * 0.587 + b * 0.114 > 150
}

// The shape's box in image pixels, for selection.
export function bounds(shape: Shape, measure?: (shape: Label) => number) {
  let points: Point[]
  if (shape.kind === 'text') {
    const lines = shape.text.split('\n')
    const width = measure ? measure(shape) : Math.max(...lines.map((line) => line.length)) * fontSize(shape) * 0.6
    points = [shape.at, [shape.at[0] + width, shape.at[1] + lines.length * fontSize(shape) * 1.2]]
  } else points = isStroke(shape) ? shape.points : [shape.from, shape.to]
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1])
  const pad = shape.kind === 'text' ? 0 : shape.width / 2
  return {
    left: Math.min(...xs) - pad,
    top: Math.min(...ys) - pad,
    right: Math.max(...xs) + pad,
    bottom: Math.max(...ys) + pad,
  }
}

function segmentDistance(p: Point, a: Point, b: Point) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1]
  const t = dx || dy ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy))) : 0
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}

// The topmost shape under a point, within `slack` image pixels of its line.
export function hit(shapes: Shape[], point: Point, slack: number, measure?: Parameters<typeof bounds>[1]) {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const shape = shapes[i]
    const near = slack + shape.width / 2
    if (shape.kind === 'text') {
      const box = bounds(shape, measure)
      if (point[0] >= box.left - slack && point[0] <= box.right + slack && point[1] >= box.top - slack && point[1] <= box.bottom + slack)
        return i
    } else if (shape.kind === 'arrow') {
      if (segmentDistance(point, shape.from, shape.to) <= near) return i
    } else if (shape.kind === 'rect') {
      const [x1, y1] = shape.from,
        [x2, y2] = shape.to
      const corners: Point[] = [
        [x1, y1],
        [x2, y1],
        [x2, y2],
        [x1, y2],
      ]
      if (corners.some((corner, k) => segmentDistance(point, corner, corners[(k + 1) % 4]) <= near)) return i
    } else if (shape.kind === 'ellipse') {
      const cx = (shape.from[0] + shape.to[0]) / 2,
        cy = (shape.from[1] + shape.to[1]) / 2
      const rx = Math.abs(shape.to[0] - shape.from[0]) / 2,
        ry = Math.abs(shape.to[1] - shape.from[1]) / 2
      if (rx && ry) {
        const r = Math.hypot((point[0] - cx) / rx, (point[1] - cy) / ry)
        if (Math.abs(r - 1) * Math.min(rx, ry) <= near) return i
      }
    } else if (isStroke(shape)) {
      const { points } = shape
      if (points.length === 1 && Math.hypot(point[0] - points[0][0], point[1] - points[0][1]) <= near) return i
      for (let k = 1; k < points.length; k++) if (segmentDistance(point, points[k - 1], points[k]) <= near) return i
    }
  }
  return -1
}

export function moveShape(shape: Shape, dx: number, dy: number): Shape {
  const shift = (p: Point): Point => [p[0] + dx, p[1] + dy]
  if (shape.kind === 'text') return { ...shape, at: shift(shape.at) }
  if (isStroke(shape)) return { ...shape, points: shape.points.map(shift) }
  return { ...shape, from: shift(shape.from), to: shift(shape.to) }
}

// Drop points closer than `step` so a long stroke stays small in metadata.
export function thin(points: Point[], step: number) {
  const kept: Point[] = []
  for (const point of points) {
    const last = kept[kept.length - 1]
    if (!last || Math.hypot(point[0] - last[0], point[1] - last[1]) >= step) kept.push(point)
  }
  const end = points[points.length - 1]
  if (end && kept[kept.length - 1] !== end) kept.push(end)
  return kept
}

const round = (shape: Shape): Shape => {
  const r = (p: Point): Point => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]
  if (shape.kind === 'text') return { ...shape, at: r(shape.at) }
  if (isStroke(shape)) return { ...shape, points: shape.points.map(r) }
  return { ...shape, from: r(shape.from), to: r(shape.to) }
}

export function isAnnotations(value: unknown): value is Annotations {
  const data = value as Annotations
  return (
    !!data &&
    data.version === 1 &&
    typeof data.original?.id === 'string' &&
    typeof data.original.path === 'string' &&
    Array.isArray(data.shapes) &&
    data.shapes.every(
      (shape) =>
        typeof shape?.color === 'string' &&
        Number.isFinite(shape.width) &&
        (['arrow', 'rect', 'ellipse'].includes(shape.kind)
          ? 'from' in shape && 'to' in shape
          : shape.kind === 'text'
            ? typeof shape.text === 'string' && Array.isArray(shape.at)
            : (shape.kind === 'pen' || shape.kind === 'marker') && Array.isArray(shape.points) && shape.points.length > 0),
    )
  )
}

// PNG: an iTXt chunk before IEND. JPEG: comment segments after the JFIF or Exif header.

const table = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(bytes: Uint8Array) {
  let c = 0xffffffff
  for (const byte of bytes) c = table[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const png = [137, 80, 78, 71, 13, 10, 26, 10]
const isPNG = (bytes: Uint8Array) => png.every((byte, i) => bytes[i] === byte)
const isJPEG = (bytes: Uint8Array) => bytes[0] === 0xff && bytes[1] === 0xd8
const comment = new TextEncoder().encode(keyword + ':')

function pngChunks(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const chunks: { type: string; start: number; data: Uint8Array }[] = []
  for (let at = 8; at + 12 <= bytes.length; ) {
    const length = view.getUint32(at)
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8))
    if (at + 12 + length > bytes.length) break
    chunks.push({ type, start: at, data: bytes.subarray(at + 8, at + 8 + length) })
    at += 12 + length
  }
  return chunks
}

function jpegSegments(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const found: { marker: number; start: number; end: number; data: Uint8Array }[] = []
  for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff; ) {
    const marker = bytes[at + 1]
    if (marker === 0xda || marker === 0xd9) break
    const end = at + 2 + view.getUint16(at + 2)
    found.push({ marker, start: at, end, data: bytes.subarray(at + 4, end) })
    at = end
  }
  return found
}

const startsWith = (data: Uint8Array, prefix: Uint8Array) => prefix.every((byte, i) => data[i] === byte)

// Replace any previous annotations in an encoded PNG or JPEG.
export function embed(bytes: Uint8Array, annotations: Annotations): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify({ ...annotations, shapes: annotations.shapes.map(round) }))
  if (isPNG(bytes)) {
    const chunks = pngChunks(bytes).filter(
      (chunk) => !(chunk.type === 'iTXt' && startsWith(chunk.data, new TextEncoder().encode(keyword + '\0'))),
    )
    const head = new TextEncoder().encode(keyword + '\0\0\0\0\0')
    const data = new Uint8Array(head.length + json.length)
    data.set(head)
    data.set(json, head.length)
    const chunk = new Uint8Array(12 + data.length)
    const view = new DataView(chunk.buffer)
    view.setUint32(0, data.length)
    chunk.set(new TextEncoder().encode('iTXt'), 4)
    chunk.set(data, 8)
    view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)))
    const parts = [bytes.subarray(0, 8)]
    for (const item of chunks) {
      if (item.type === 'IEND') parts.push(chunk)
      parts.push(bytes.subarray(item.start, item.start + 12 + item.data.length))
    }
    return concat(parts)
  }
  if (isJPEG(bytes)) {
    const segments = jpegSegments(bytes)
    const old = segments.filter((item) => item.marker === 0xfe && startsWith(item.data, comment))
    // JFIF and Exif headers stay first; the drawing follows them.
    let insert = 2
    for (const item of segments)
      if ((item.marker >= 0xe0 && item.marker <= 0xef) || old.includes(item)) insert = item.end
      else break
    // A segment holds at most 65,533 bytes; split longer data.
    const added: Uint8Array[] = []
    const room = 65533 - comment.length
    for (let i = 0; i < json.length || i === 0; i += room) {
      const piece = json.subarray(i, i + room)
      const segment = new Uint8Array(4 + comment.length + piece.length)
      segment.set([0xff, 0xfe])
      new DataView(segment.buffer).setUint16(2, 2 + comment.length + piece.length)
      segment.set(comment, 4)
      segment.set(piece, 4 + comment.length)
      added.push(segment)
    }
    const parts: Uint8Array[] = []
    let at = 0
    for (const item of [...old, { start: bytes.length, end: bytes.length }]) {
      if (insert >= at && insert <= item.start && !parts.includes(added[0]))
        parts.push(bytes.subarray(at, insert), ...added, bytes.subarray(insert, item.start))
      else parts.push(bytes.subarray(at, item.start))
      at = item.end
    }
    return concat(parts)
  }
  throw new Error('Only PNG and JPEG pictures can keep their drawing.')
}

export function extract(bytes: Uint8Array): Annotations | undefined {
  let text: string | undefined
  if (isPNG(bytes)) {
    const prefix = new TextEncoder().encode(keyword + '\0')
    const chunk = pngChunks(bytes).find((item) => item.type === 'iTXt' && startsWith(item.data, prefix))
    // keyword, NUL, compression flag and method, empty language and translation.
    if (chunk && chunk.data[prefix.length] === 0) text = new TextDecoder().decode(chunk.data.subarray(prefix.length + 4))
  } else if (isJPEG(bytes)) {
    const pieces = jpegSegments(bytes)
      .filter((item) => item.marker === 0xfe && startsWith(item.data, comment))
      .map((item) => item.data.subarray(comment.length))
    if (pieces.length) text = new TextDecoder().decode(concat(pieces))
  }
  if (text === undefined) return
  try {
    const value: unknown = JSON.parse(text)
    return isAnnotations(value) ? value : undefined
  } catch {
    return
  }
}

function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}
