import { expect, it } from 'vitest'
import { firstView, keepInView } from './whiteboardView'

const room = { width: 600, height: 300 }

it('starts in the middle of a small drawing and at the corner of a large one', () => {
  expect(firstView({ x: 100, y: 50, width: 200, height: 100 }, room)).toEqual({ x: 200, y: 100, zoom: 1 })
  expect(firstView({ x: 100, y: 50, width: 4000, height: 100 }, room)).toEqual({ x: 400, y: 100, zoom: 1 })
})

it('moves freely while some of the drawing is in view', () => {
  const drawing = { x: 0, y: 0, width: 1000, height: 1000 }
  const view = { x: -200, y: 1100, zoom: 1 }
  expect(keepInView(view, drawing, room)).toEqual(view)
  // 48 pixels of it stay, at any zoom.
  expect(keepInView({ x: -9999, y: 9999, zoom: 1 }, drawing, room)).toEqual({ x: -252, y: 1102, zoom: 1 })
  expect(keepInView({ x: -9999, y: 0, zoom: 0.5 }, drawing, room).x).toBe(-504)
})

it('keeps a drawing in view that is smaller than what always stays', () => {
  const dot = { x: 0, y: 0, width: 10, height: 10 }
  expect(keepInView({ x: 9999, y: 5, zoom: 1 }, dot, room)).toEqual({ x: 305, y: 5, zoom: 1 })
})
