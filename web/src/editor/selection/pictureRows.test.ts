import { describe, expect, it } from 'vitest'
import { placeIn, type Box } from './pictureRows'

// Two pictures of 200 by 100 pixels with some space between them, and one that is lower.
const box = (left: number, right: number, bottom = 100): Box => ({ left, right, top: 0, bottom })
const row = [box(0, 200), box(210, 410), box(420, 520, 60)]

describe('the place at a point in a row of pictures', () => {
  it('is in front of a picture over its left half, and behind it over the right one', () => {
    expect(placeIn(row, 99, 50)).toBe(0)
    expect(placeIn(row, 101, 50)).toBe(1)
    expect(placeIn(row, 205, 50)).toBe(1)
    expect(placeIn(row, 311, 50)).toBe(2)
    expect(placeIn(row, 471, 50)).toBe(3)
  })
  it('is at an end beside the row', () => {
    expect(placeIn(row, -300, 50)).toBe(0)
    expect(placeIn(row, 900, 50)).toBe(3)
  })
  it('is above or below near the edges', () => {
    expect(placeIn(row, 100, 14)).toBe('above')
    expect(placeIn(row, 100, 16)).toBe(1)
    expect(placeIn(row, 100, 84)).toBe(1)
    expect(placeIn(row, 100, 86)).toBe('below')
    // The lower edge is that of the whole row.
    expect(placeIn(row, 500, 58)).toBe(3)
  })
  it('leaves most of a high picture for the places beside it', () => {
    const high = [box(0, 600, 900)]
    expect(placeIn(high, 500, 43)).toBe('above')
    expect(placeIn(high, 500, 45)).toBe(1)
    expect(placeIn(high, 500, 855)).toBe(1)
    expect(placeIn(high, 500, 857)).toBe('below')
  })
})
