import { expect, it } from 'vitest'
import { moved, resized, rounded, withRatio } from './crop'

const area = { width: 400, height: 300 }
const box = { x: 100, y: 100, width: 200, height: 100 }
const none = { x: 0, y: 0 }

it('moves a box within the picture', () => {
  expect(moved(box, { x: 20, y: -30 }, area)).toEqual({ ...box, x: 120, y: 70 })
  expect(moved(box, { x: 900, y: -900 }, area)).toEqual({ ...box, x: 200, y: 0 })
})

it('moves an edge or a corner, and leaves the opposite one', () => {
  expect(resized(box, { x: 1, y: 0.5 }, { x: 50, y: 70 }, area, 20)).toEqual({ ...box, width: 250 })
  expect(resized(box, { x: 0, y: 0 }, { x: -20, y: 10 }, area, 20)).toEqual({
    x: 80,
    y: 110,
    width: 220,
    height: 90,
  })
  // It stops at the edge of the picture and stays large enough to be seen.
  expect(resized(box, { x: 1, y: 1 }, { x: 900, y: 900 }, area, 20)).toMatchObject({
    width: 300,
    height: 200,
  })
  expect(resized(box, { x: 0, y: 0.5 }, { x: 900, y: 0 }, area, 20)).toMatchObject({ x: 280, width: 20 })
})

it('keeps a ratio while it is resized', () => {
  const square = { x: 100, y: 100, width: 100, height: 100 }
  expect(resized(square, { x: 1, y: 1 }, { x: 40, y: 10 }, area, 20, 1)).toEqual({
    ...square,
    width: 140,
    height: 140,
  })
  // The upper left corner moves, so the lower right one stays.
  expect(resized(square, { x: 0, y: 0 }, { x: -50, y: 0 }, area, 20, 1)).toEqual({
    x: 50,
    y: 50,
    width: 150,
    height: 150,
  })
  // An edge takes the other two along, around the middle, and all of it stays in the picture.
  expect(resized(square, { x: 1, y: 0.5 }, { x: 60, y: 0 }, area, 20, 1)).toEqual({
    x: 100,
    y: 70,
    width: 160,
    height: 160,
  })
  expect(resized(square, { x: 1, y: 0.5 }, { x: 900, y: 0 }, area, 20, 1)).toEqual({
    x: 100,
    y: 0,
    width: 300,
    height: 300,
  })
  expect(resized(square, { x: 1, y: 1 }, { x: 900, y: 900 }, area, 20, 1)).toMatchObject({ width: 200 })
})

it('gives a box another ratio around its middle', () => {
  expect(withRatio(box, 2, area)).toEqual(box)
  const square = withRatio({ x: 0, y: 0, width: 400, height: 300 }, 1, area)
  expect(square).toEqual({ x: 50, y: 0, width: 300, height: 300 })
  const wide = withRatio({ x: 0, y: 200, width: 100, height: 100 }, 4, area)
  expect(wide.width / wide.height).toBeCloseTo(4)
  expect(wide.x).toBe(0)
})

it('has whole pixels in the picture', () => {
  expect(rounded({ x: 10.4, y: 0, width: 20.4, height: 299.9 }, area)).toEqual({
    x: 10,
    y: 0,
    width: 21,
    height: 300,
  })
  expect(rounded({ x: 399.9, y: 0, width: 0.1, height: 1 }, area)).toEqual({
    x: 399,
    y: 0,
    width: 1,
    height: 1,
  })
  expect(moved(box, none, area)).toEqual(box)
})
