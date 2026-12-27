import { describe, expect, it } from 'vitest'
import { embed, extract, safeObjects, type SavedEdits } from './drawingFile'
import { asIs } from './pictureLayout'

// A 2×1 RGB PNG and the smallest JPEG header with one existing comment.
const png = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 2, 0, 0, 0, 1, 8, 2, 0, 0, 0, 123,
  64, 232, 221, 0, 0, 0, 15, 73, 68, 65, 84, 120, 156, 99, 248, 207, 192, 192, 240, 159, 1, 0, 7, 255, 1, 255,
  1, 127, 137, 167, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
])
const jpeg = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xfe, 0, 5, 104, 105, 33, 0xff, 0xda, 0, 2, 9, 9, 0xff, 0xd9,
])

const drawing: SavedEdits = {
  layout: asIs,
  original: { id: 'asset-1', path: 'assets/photo.png' },
  objects: [
    {
      type: 'Path',
      path: [
        ['M', 1, 2],
        ['L', 30, 40],
      ],
      stroke: '#e5383b',
      fill: '#e5383b',
      strokeWidth: 3,
    },
    {
      type: 'Rect',
      left: 4,
      top: 4,
      width: 20,
      height: 10,
      stroke: '#2f7fe0',
      fill: 'transparent',
      shadow: null,
    },
    { type: 'IText', text: 'Look\nhere', fill: '#111111', fontSize: 15, styles: [] },
  ],
}

function crcOK(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer)
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  for (let at = 8; at < bytes.length;) {
    const length = view.getUint32(at)
    let c = 0xffffffff
    for (const byte of bytes.subarray(at + 4, at + 8 + length)) c = table[(c ^ byte) & 0xff] ^ (c >>> 8)
    if ((c ^ 0xffffffff) >>> 0 !== view.getUint32(at + 8 + length)) return false
    at += 12 + length
  }
  return true
}

describe('a drawing in a picture', () => {
  it('keeps the drawing inside a PNG and replaces it on the next save', () => {
    const once = embed(png, drawing)
    expect(crcOK(once)).toBe(true)
    // The new chunk goes right before IEND, and the picture data is untouched.
    expect(String.fromCharCode(...once.subarray(once.length - 8, once.length - 4))).toBe('IEND')
    expect(once.subarray(0, png.length - 12)).toEqual(png.subarray(0, png.length - 12))
    const read = extract(once)!
    expect(read.original).toEqual(drawing.original)
    expect(read.objects[0]).toEqual(drawing.objects[0])
    // Per-character text styles are dropped; the tools never set any.
    expect(read.objects[2]).toEqual({ type: 'IText', text: 'Look\nhere', fill: '#111111', fontSize: 15 })
    const twice = embed(once, { ...drawing, objects: drawing.objects.slice(1) })
    expect(extract(twice)!.objects).toHaveLength(2)
    expect(twice.length).toBeLessThan(once.length)
    expect(extract(png)).toBeUndefined()
  })

  it('keeps the drawing in JPEG comments and leaves other comments alone', () => {
    const once = embed(jpeg, drawing)
    expect(Array.from(once.subarray(0, 10))).toEqual([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xfe])
    // Everything after the JFIF header, the other comment included, is unchanged.
    expect(Array.from(once.subarray(once.length - jpeg.length + 8))).toEqual(Array.from(jpeg.subarray(8)))
    expect(extract(once)!.objects).toHaveLength(3)
    const big: SavedEdits = {
      ...drawing,
      objects: [
        { type: 'Path', path: Array.from({ length: 9000 }, (_, i) => ['L', i, i % 7]), stroke: '#000000' },
      ],
    }
    const split = embed(once, big)
    expect(split.length).toBeGreaterThan(65536)
    expect(extract(split)!.objects[0]).toEqual(big.objects[0])
    expect(Array.from(split.subarray(0, 8))).toEqual(Array.from(jpeg.subarray(0, 8)))
    expect(Array.from(split.subarray(split.length - jpeg.length + 8))).toEqual(Array.from(jpeg.subarray(8)))
  })

  it('keeps how the picture is cropped and turned, which only newer copies of Folio can read', () => {
    const layout = { turn: 1, mirror: true, crop: { x: 1, y: 2, width: 30, height: 40 } }
    const cropped = embed(png, { ...drawing, layout })
    expect(extract(cropped)).toMatchObject({ layout, original: drawing.original })
    const text = new TextDecoder().decode(cropped)
    expect(text).toContain('"version":2')
    expect(new TextDecoder().decode(embed(cropped, drawing))).toContain('"version":1')
    expect(extract(new TextEncoder().encode(text.replace('"turn":1', '"turn":9')))).toBeUndefined()
  })

  it('ignores damaged or foreign data', () => {
    const broken = embed(png, drawing)
    const text = new TextDecoder().decode(broken).replace('"version":1', '"version":7')
    expect(extract(new TextEncoder().encode(text))).toBeUndefined()
    expect(() => embed(new Uint8Array([1, 2, 3]), drawing)).toThrow()
  })

  it('only accepts the marks the tools make, with plain values', () => {
    expect(safeObjects(drawing.objects)).toHaveLength(3)
    // Images, patterns and clip paths could load URLs or hide content.
    expect(safeObjects([{ type: 'Image', src: 'https://example.com/x.png' }])).toBeUndefined()
    expect(
      safeObjects([{ type: 'Rect', fill: { type: 'pattern', source: 'https://example.com' } }]),
    ).toBeUndefined()
    expect(safeObjects([{ type: 'Path', path: [], clipPath: { type: 'Rect' } }])).toBeUndefined()
    expect(safeObjects([{ type: 'Group', objects: [] }])).toBeUndefined()
    expect(safeObjects('nope')).toBeUndefined()
    const [polluted] = safeObjects(JSON.parse('[{"type":"Rect","__proto__":[1]}]'))!
    expect(Object.getPrototypeOf(polluted)).toBe(Object.prototype)
    expect(safeObjects(Array.from({ length: 2001 }, () => ({ type: 'Rect' })))).toBeUndefined()
    const broken = new TextDecoder().decode(embed(png, drawing)).replace('"type":"Rect"', '"type":"Image"')
    expect(extract(new TextEncoder().encode(broken))).toBeUndefined()
  })
})
