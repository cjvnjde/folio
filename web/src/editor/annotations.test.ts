import { describe, expect, it } from 'vitest'
import { bounds, embed, extract, hit, moveShape, thin, type Annotations, type Shape } from './annotations'

// A 2×1 RGB PNG and the smallest JPEG header with one existing comment.
const png = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 2, 0, 0, 0, 1, 8, 2, 0, 0, 0, 123, 64, 232,
  221, 0, 0, 0, 15, 73, 68, 65, 84, 120, 156, 99, 248, 207, 192, 192, 240, 159, 1, 0, 7, 255, 1, 255, 1, 127, 137, 167,
  0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
])
const jpeg = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xfe, 0, 5, 104, 105, 33, 0xff, 0xda, 0, 2, 9, 9, 0xff, 0xd9,
])

const drawing: Annotations = {
  version: 1,
  original: { id: 'asset-1', path: 'assets/photo.png' },
  shapes: [
    { kind: 'arrow', from: [1, 2], to: [30.04, 40], color: '#e5383b', width: 3 },
    { kind: 'pen', points: [[0, 0], [5, 5], [10, 0]], color: '#2f7fe0', width: 2 },
    { kind: 'text', at: [4, 4], text: 'Look\nhere', color: '#111111', width: 3 },
  ],
}

function crcOK(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer)
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  for (let at = 8; at < bytes.length; ) {
    const length = view.getUint32(at)
    let c = 0xffffffff
    for (const byte of bytes.subarray(at + 4, at + 8 + length)) c = table[(c ^ byte) & 0xff] ^ (c >>> 8)
    if (((c ^ 0xffffffff) >>> 0) !== view.getUint32(at + 8 + length)) return false
    at += 12 + length
  }
  return true
}

describe('annotations', () => {
  it('keeps the drawing inside a PNG and replaces it on the next save', () => {
    const once = embed(png, drawing)
    expect(crcOK(once)).toBe(true)
    // The new chunk goes right before IEND, and the picture data is untouched.
    expect(String.fromCharCode(...once.subarray(once.length - 8, once.length - 4))).toBe('IEND')
    expect(once.subarray(0, png.length - 12)).toEqual(png.subarray(0, png.length - 12))
    const read = extract(once)!
    expect(read.original).toEqual(drawing.original)
    expect(read.shapes[0]).toEqual({ ...drawing.shapes[0], to: [30, 40] })
    expect(read.shapes[2]).toEqual(drawing.shapes[2])
    const twice = embed(once, { ...drawing, shapes: drawing.shapes.slice(1) })
    expect(extract(twice)!.shapes).toHaveLength(2)
    expect(twice.length).toBeLessThan(once.length)
    expect(extract(png)).toBeUndefined()
  })

  it('keeps the drawing in JPEG comments and leaves other comments alone', () => {
    const once = embed(jpeg, drawing)
    expect(Array.from(once.subarray(0, 10))).toEqual([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xfe])
    // Everything after the JFIF header, the other comment included, is unchanged.
    expect(Array.from(once.subarray(once.length - jpeg.length + 8))).toEqual(Array.from(jpeg.subarray(8)))
    expect(extract(once)!.shapes).toHaveLength(3)
    const big: Annotations = {
      ...drawing,
      shapes: [{ kind: 'pen', points: Array.from({ length: 9000 }, (_, i) => [i, i % 7]), color: '#000000', width: 1 }],
    }
    const split = embed(once, big)
    expect(split.length).toBeGreaterThan(65536)
    expect(extract(split)!.shapes[0]).toEqual(big.shapes[0])
    expect(Array.from(split.subarray(0, 8))).toEqual(Array.from(jpeg.subarray(0, 8)))
    expect(Array.from(split.subarray(split.length - jpeg.length + 8))).toEqual(Array.from(jpeg.subarray(8)))
  })

  it('ignores damaged or foreign data', () => {
    const broken = embed(png, drawing)
    const text = new TextDecoder().decode(broken).replace('"version":1', '"version":7')
    expect(extract(new TextEncoder().encode(text))).toBeUndefined()
    expect(() => embed(new Uint8Array([1, 2, 3]), drawing)).toThrow()
  })

  it('finds, moves and thins shapes', () => {
    const shapes: Shape[] = [
      { kind: 'rect', from: [10, 10], to: [50, 50], color: '#000', width: 2 },
      { kind: 'arrow', from: [0, 100], to: [100, 100], color: '#000', width: 4 },
    ]
    expect(hit(shapes, [30, 11], 3)).toBe(0)
    // Inside a rectangle is not on it.
    expect(hit(shapes, [30, 30], 3)).toBe(-1)
    expect(hit(shapes, [60, 102], 3)).toBe(1)
    const moved = moveShape(shapes[0], 5, -5)
    expect(moved).toMatchObject({ from: [15, 5], to: [55, 45] })
    expect(bounds(moved)).toEqual({ left: 14, top: 4, right: 56, bottom: 46 })
    const points = thin(
      Array.from({ length: 50 }, (_, i) => [i / 10, 0] as [number, number]),
      1,
    )
    expect(points.length).toBeLessThan(8)
    expect(points[points.length - 1]).toEqual([4.9, 0])
  })
})
