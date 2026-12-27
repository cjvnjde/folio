import { expect, it } from 'vitest'
import { allOf, between, inside, nextZoom, reveal, windowOf, zoomAt, type Frame } from './pictureView'

// A part of a picture that is shown at half its size, in its place in a note.
const part = { x: 100, y: 50, width: 800, height: 400 }
const note: Frame = { part, scale: 0.5, room: { width: 400, height: 200 } }
// Over the page there is room at all sides.
const page: Frame = { ...note, room: { width: 600, height: 500 } }

it('shows all of the picture, and never something beside it', () => {
  expect(windowOf(note, allOf(part))).toEqual(part)
  expect(windowOf(page, allOf(part))).toEqual(part)
  expect(inside(note, { x: -999, y: 999, zoom: 2 })).toEqual({ x: 300, y: 350, zoom: 2 })
  expect(inside(note, { x: 0, y: 0, zoom: 0.3 })).toEqual(allOf(part))
  expect(inside(note, { x: 500, y: 250, zoom: 99 }).zoom).toBe(16)
})

it('takes the room that the page has before it cuts something off', () => {
  // Twice as large it is 800 pixels wide and 400 high.
  expect(windowOf(page, inside(page, { x: 0, y: 0, zoom: 2 }))).toEqual({
    x: 100,
    y: 50,
    width: 600,
    height: 400,
  })
  expect(windowOf(note, inside(note, { x: 0, y: 0, zoom: 2 }))).toEqual({
    x: 100,
    y: 50,
    width: 400,
    height: 200,
  })
})

it('leaves the point that it zooms around in its place', () => {
  const at = { x: -120, y: 30 }
  const pointAt = (view: { x: number; y: number; zoom: number }) => [
    view.x + at.x / note.scale / view.zoom,
    view.y + at.y / note.scale / view.zoom,
  ]
  const start = allOf(part)
  const near = zoomAt(note, start, 3, at)
  expect(near.zoom).toBe(3)
  pointAt(near).forEach((value, index) => expect(value).toBeCloseTo(pointAt(start)[index]))
  const half = between(start, near, 0.5)
  pointAt(half).forEach((value, index) => expect(value).toBeCloseTo(pointAt(start)[index]))
  // Beyond the largest it stays where it is.
  const most = zoomAt(note, start, 16, at)
  expect(zoomAt(note, most, 40, { x: 100, y: 100 })).toEqual(most)
  expect(zoomAt(note, near, 1, { x: 100, y: 100 })).toEqual(start)
})

it('goes in steps, also from a zoom between them', () => {
  expect([1, 2, 2.4, 16].map((zoom) => nextZoom(zoom, true))).toEqual([2, 3, 3, 16])
  expect([1, 1.6, 2.04, 16].map((zoom) => nextZoom(zoom, false))).toEqual([1, 1, 1, 12])
})

it('moves only as far as something needs to be seen', () => {
  // From 300 to 700, and from 150 to 350, with 24 pixels of the page at each side.
  const view = { x: 500, y: 250, zoom: 2 }
  expect(reveal(note, view, { x: 400, y: 200, width: 0, height: 40 })).toEqual(view)
  expect(reveal(note, view, { x: 720, y: 200, width: 0, height: 40 })).toEqual({ x: 544, y: 250, zoom: 2 })
  expect(reveal(note, view, { x: 400, y: 100, width: 0, height: 40 })).toEqual({ x: 500, y: 176, zoom: 2 })
  // The picture ends there.
  expect(reveal(note, view, { x: 895, y: 200, width: 0, height: 40 }).x).toBe(700)
  expect(reveal(note, view, { x: 400, y: 100, width: 0, height: 300 })).toEqual(view)
})
