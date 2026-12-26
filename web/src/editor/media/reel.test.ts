import { expect, it } from 'vitest'
import { nextStop } from './reel'

// Where four pictures start.
const stops = [0, 300, 420, 800]

it('scrolls a gallery to the next picture on either side', () => {
  expect(nextStop(stops, 0, true)).toBe(300)
  expect(nextStop(stops, 300, true)).toBe(420)
  expect(nextStop(stops, 420, false)).toBe(300)
  expect(nextStop(stops, 300, false)).toBe(0)
})

it('lines up a picture that is partly scrolled away', () => {
  expect(nextStop(stops, 350, true)).toBe(420)
  expect(nextStop(stops, 350, false)).toBe(300)
})

it('takes a scroll that stopped a little off as being at the picture', () => {
  expect(nextStop(stops, 298.5, true)).toBe(420)
  expect(nextStop(stops, 301.5, false)).toBe(0)
})

it('has nowhere to go past the ends', () => {
  expect(nextStop(stops, 800, true)).toBeUndefined()
  expect(nextStop(stops, 0, false)).toBeUndefined()
})
