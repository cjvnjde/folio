import { expect, it } from 'vitest'
import { bringInView, firstView, keepInView, pageView, wheelZoom, wholeView, zoomAt } from './whiteboardView'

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

it('brings back what the larger page showed outside of the window', () => {
  const small = { x: 0, y: 0, width: 200, height: 100 }
  expect(bringInView({ x: 100, y: 400, zoom: 1 }, small, room)).toEqual({ x: 100, y: 134, zoom: 1 })
  expect(bringInView({ x: 0, y: 20, zoom: 1 }, small, room)).toEqual({ x: 0, y: 20, zoom: 1 })
  const large = { x: 0, y: 0, width: 4000, height: 4000 }
  expect(bringInView({ x: -500, y: 2000, zoom: 1 }, large, room)).toEqual({ x: 284, y: 2000, zoom: 1 })
  expect(bringInView({ x: 9999, y: 2000, zoom: 2 }, large, room).x).toBe(3858)
})

it('fits all of a drawing into the window', () => {
  expect(wholeView({ x: 100, y: 0, width: 1136, height: 100 }, room)).toEqual({ x: 668, y: 50, zoom: 0.5 })
  expect(wholeView({ x: 0, y: 0, width: 20, height: 20 }, room)).toEqual({ x: 10, y: 10, zoom: 1 })
  // Also below the limit of the wheel, which then doesn't jump.
  const far = wholeView({ x: 0, y: 0, width: 56_800, height: 100 }, room)
  expect(far.zoom).toBe(0.01)
  expect(zoomAt(far, 2, { x: 0, y: 0 }).zoom).toBe(0.02)
})

it('shows all of a drawing on its own page, clear of the header and the tools', () => {
  const drawing = { x: 0, y: 0, width: 2000, height: 1200 }
  const top = (size: typeof room) => {
    const { y, zoom } = pageView(drawing, size)
    return size.height / 2 - y * zoom
  }
  expect(top({ width: 1200, height: 600 })).toBeGreaterThanOrEqual(64)
  // The tools have a row of their own there.
  expect(top({ width: 800, height: 400 })).toBeGreaterThanOrEqual(110)
})

it('zooms around the pointer', () => {
  const at = { x: 100, y: -50 }
  const before = { x: 10, y: 20, zoom: 1 }
  const after = zoomAt(before, 2, at)
  expect(after.zoom).toBe(2)
  const under = ({ x, y, zoom }: typeof before) => [x + at.x / zoom, y + at.y / zoom]
  expect(under(after)).toEqual(under(before))
  expect(zoomAt(after, 0.5, at)).toEqual(before)
  expect(zoomAt(before, 1000, at).zoom).toBe(4)
  expect(zoomAt(before, 0.0001, at).zoom).toBe(0.1)
})

it('zooms by a little with each step of a mouse wheel, and undoes it on the way back', () => {
  expect(wheelZoom(-120)).toBeCloseTo(1.18, 2)
  expect(wheelZoom(120) * wheelZoom(-120)).toBeCloseTo(1)
})
