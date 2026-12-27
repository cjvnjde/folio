import { expect, it } from 'vitest'
import { asIs, isAsIs, mirror, readLayout, shownPart, tidy, turnRight, type Layout } from './pictureLayout'

const size = { width: 400, height: 300 }
const crop = { x: 10, y: 20, width: 100, height: 50 }

it('turns a picture with its crop, and comes back after four times', () => {
  const { layout, point, angle } = turnRight(size, { ...asIs, crop })
  // The left edge is at the top now, and the upper edge at the right.
  expect(layout).toEqual({ turn: 1, mirror: false, crop: { x: 230, y: 10, width: 50, height: 100 } })
  expect(point({ x: 0, y: 0 })).toEqual({ x: 300, y: 0 })
  expect(angle(300)).toBe(30)
  let turning: Layout = { ...asIs, crop }
  for (let i = 0; i < 4; i++) turning = turnRight(size, turning).layout
  expect(turning).toEqual({ ...asIs, crop })
})

it('mirrors what is shown, also when it is turned', () => {
  expect(mirror(size, { ...asIs, crop }).layout).toEqual({
    turn: 0,
    mirror: true,
    crop: { x: 290, y: 20, width: 100, height: 50 },
  })
  // Left and right of the turned picture are the top and the bottom of the original.
  const turned = turnRight(size, asIs).layout
  expect(mirror(size, turned).layout).toEqual({ turn: 3, mirror: true })
  expect(isAsIs(mirror(size, mirror(size, asIs).layout).layout)).toBe(true)
})

it('leaves out what makes no difference', () => {
  expect(tidy(size, { ...asIs, crop: { x: 0.2, y: 0, width: 399.9, height: 300 }, width: 400 })).toEqual(asIs)
  expect(tidy(size, { ...asIs, crop, width: 100 })).toEqual({ ...asIs, crop })
  expect(tidy(size, { ...asIs, crop, width: 60.4 })).toEqual({ ...asIs, crop, width: 60 })
  // A file from elsewhere can have a crop beside the picture.
  expect(shownPart(size, tidy(size, { ...asIs, crop: { x: 390, y: 0, width: 90, height: 900 } }))).toEqual({
    x: 390,
    y: 0,
    width: 10,
    height: 300,
  })
})

it('keeps the scale of the saved picture when it is turned', () => {
  const { layout } = turnRight(size, { ...asIs, width: 200 })
  expect(layout.width).toBe(150)
})

it('reads only layouts', () => {
  expect(readLayout({ turn: 1, mirror: true, crop: { ...crop, more: 1 } })).toEqual({
    turn: 1,
    mirror: true,
    crop,
  })
  for (const wrong of [
    null,
    'x',
    {},
    { turn: 5, mirror: true },
    { ...asIs, crop: { x: 1 } },
    { ...asIs, width: 'a' },
  ])
    expect(readLayout(wrong)).toBeUndefined()
})
