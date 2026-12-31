// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from 'vitest'
import { nextStop, scrollReel, type ReelEdges } from './reel'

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

it('watches overflow and steps across items while ignoring the trailing margin', () => {
  const disconnect = vi.fn()
  const observed: Element[] = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(element: Element) {
        observed.push(element)
      }
      disconnect = disconnect
    },
  )
  onTestFinished(() => void vi.unstubAllGlobals())

  const strip = document.createElement('div')
  strip.style.paddingRight = '40px'
  document.body.append(strip)
  onTestFinished(() => strip.remove())
  let scrollLeft = 0
  Object.defineProperties(strip, {
    clientWidth: { get: () => 500 },
    scrollWidth: { get: () => 1040 },
    scrollLeft: {
      get: () => scrollLeft,
      set: (value: number) => {
        scrollLeft = value
      },
    },
  })
  const scrolled = vi.fn(({ left }: ScrollToOptions) => {
    scrollLeft = left ?? scrollLeft
    strip.dispatchEvent(new Event('scroll'))
  })
  strip.scrollTo = scrolled as typeof strip.scrollTo
  for (const offset of [40, 290, 540, 790]) {
    const item = document.createElement('div')
    Object.defineProperty(item, 'offsetLeft', { get: () => offset })
    strip.append(item)
  }

  let edges: ReelEdges = { before: false, after: false }
  const control = scrollReel(strip, (next) => (edges = next))
  expect(observed).toHaveLength(5)
  expect(edges).toEqual({ before: false, after: true })

  control.step(true)
  expect(scrollLeft).toBe(250)
  expect(edges).toEqual({ before: true, after: true })

  control.step(true)
  expect(scrollLeft).toBe(500)
  // Only the 40px right padding remains past scrollLeft 500.
  expect(edges).toEqual({ before: true, after: false })

  control.step(false)
  expect(scrollLeft).toBe(250)
  expect(edges).toEqual({ before: true, after: true })

  control.stop()
  expect(disconnect).toHaveBeenCalledOnce()
})
