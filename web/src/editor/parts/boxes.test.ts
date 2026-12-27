// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { boxIn, isInside, lineBoxes, rectOf } from './boxes'

const rect = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom })
const line = (left: number, top: number, right: number, bottom: number) =>
  expect.objectContaining(rect(left, top, right, bottom))

it('gives a place in percent and back', () => {
  const area = new DOMRect(100, 50, 200, 400)
  const box = boxIn(area, rect(150, 150, 200, 250))
  expect(box).toEqual({ x: 25, y: 25, width: 25, height: 25 })
  expect(rectOf(area, box)).toMatchObject({ x: 150, y: 150, width: 50, height: 100 })
})

it('makes one box of the pieces of a line', () => {
  // A bold word is higher, and the last piece lies on the one before.
  expect(lineBoxes([rect(10, 10, 50, 20), rect(50, 8, 90, 21), rect(80, 10, 120, 20)])).toEqual([
    line(10, 8, 120, 21),
  ])
  expect(lineBoxes([rect(10, 10, 10, 20), rect(10, 10, 50, 10)])).toEqual([])
})

it('keeps the order of the text over two columns', () => {
  const last = rect(10, 200, 90, 210)
  const [first, second] = [rect(110, 10, 190, 20), rect(110, 22, 150, 32)]
  expect(lineBoxes([last, first, second])).toEqual([
    line(10, 200, 90, 210),
    line(110, 10, 190, 20),
    line(110, 22, 150, 32),
  ])
  // Lines beside each other are not one line.
  expect(lineBoxes([rect(10, 10, 90, 20), rect(110, 10, 190, 20)])).toHaveLength(2)
})

it('knows what is inside something else', () => {
  const outer = { x: 10, y: 10, width: 30, height: 2 }
  expect(isInside(outer, outer)).toBe(true)
  expect(isInside({ ...outer, x: 9.9 }, outer)).toBe(true)
  expect(isInside({ ...outer, width: 40 }, outer)).toBe(false)
  expect(isInside({ ...outer, y: 20 }, outer)).toBe(false)
})
