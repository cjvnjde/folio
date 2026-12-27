import { asIs, isAsIs, readLayout, type Layout } from './pictureLayout'

// The marks on a picture, kept as Fabric.js objects, and how it is cropped and turned. A
// saved copy embeds them with a reference to the original file, so each of them
// can be changed and the original can be restored later. internal/vault/edited.go reads it.

/** The marks as FabricObject.toObject() writes them, in pixels of the turned picture. */
export type Objects = Record<string, unknown>[]
/** What was done with a picture. */
export interface Edits {
  objects: Objects
  layout: Layout
}
export interface SavedEdits extends Edits {
  original: { id: string; path: string }
}
export const unedited: Edits = { objects: [], layout: asIs }
export const isUnedited = ({ objects, layout }: Edits) => !objects.length && isAsIs(layout)

// Existing files have it, so it can't change.
const keyword = 'folio-annotations'

// Only the kinds of mark the drawing tools make. A file from elsewhere must
// not make Fabric load images, patterns or other objects that fetch URLs.
const kinds = new Set(['Path', 'Rect', 'Ellipse', 'IText'])
const plain = (value: unknown): boolean =>
  value === null ||
  ['string', 'number', 'boolean'].includes(typeof value) ||
  (Array.isArray(value) && value.length <= 100_000 && value.every(plain))

// Copies the objects with only plain values, or returns undefined.
export function safeObjects(value: unknown) {
  if (!Array.isArray(value) || value.length > 2000) return
  const objects: Record<string, unknown>[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return
    const object = item as Record<string, unknown>
    if (typeof object.type !== 'string' || !kinds.has(object.type)) return
    const copy: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(object)) {
      // Text keeps per-character styles in objects. The tools never set any.
      if (key === 'styles' || key === '__proto__') continue
      if (!plain(entry)) return
      copy[key] = entry
    }
    objects.push(copy)
  }
  return objects
}

// The first version has only marks. A copy of Folio that knows no other shows a picture with
// a layout as it is, instead of putting its marks in the wrong place.
function write({ original, objects, layout }: SavedEdits) {
  return JSON.stringify(
    isAsIs(layout) ? { version: 1, original, objects } : { version: 2, original, layout, objects },
  )
}

function read(text: string): SavedEdits | undefined {
  try {
    const { version, original, ...data } = JSON.parse(text)
    if (typeof original?.id !== 'string' || typeof original.path !== 'string') return
    const objects = safeObjects(data.objects)
    const layout = version === 1 ? asIs : version === 2 ? readLayout(data.layout) : undefined
    return objects && layout && { original: { id: original.id, path: original.path }, objects, layout }
  } catch {
    return
  }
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
  for (let at = 8; at + 12 <= bytes.length;) {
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
  for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff;) {
    const marker = bytes[at + 1]
    if (marker === 0xda || marker === 0xd9) break
    const end = at + 2 + view.getUint16(at + 2)
    found.push({ marker, start: at, end, data: bytes.subarray(at + 4, end) })
    at = end
  }
  return found
}

const startsWith = (data: Uint8Array, prefix: Uint8Array) => prefix.every((byte, i) => data[i] === byte)

// Puts the edits into an encoded PNG or JPEG, instead of any earlier ones.
export function embed(bytes: Uint8Array, edits: SavedEdits): Uint8Array {
  const json = new TextEncoder().encode(write(edits))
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
    // JFIF and Exif headers stay first; the edits follow them.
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
  throw new Error('Only PNG and JPEG pictures can keep their edits.')
}

/** Reads the edits from a picture. */
export function extract(bytes: Uint8Array): SavedEdits | undefined {
  let text: string | undefined
  if (isPNG(bytes)) {
    const prefix = new TextEncoder().encode(keyword + '\0')
    const chunk = pngChunks(bytes).find((item) => item.type === 'iTXt' && startsWith(item.data, prefix))
    // keyword, NUL, compression flag and method, empty language and translation.
    if (chunk && chunk.data[prefix.length] === 0)
      text = new TextDecoder().decode(chunk.data.subarray(prefix.length + 4))
  } else if (isJPEG(bytes)) {
    const pieces = jpegSegments(bytes)
      .filter((item) => item.marker === 0xfe && startsWith(item.data, comment))
      .map((item) => item.data.subarray(comment.length))
    if (pieces.length) text = new TextDecoder().decode(concat(pieces))
  }
  return text === undefined ? undefined : read(text)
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
