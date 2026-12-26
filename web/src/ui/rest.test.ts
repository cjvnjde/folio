// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { whileResting } from './rest'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function open() {
  const host = document.createElement('div')
  document.body.replaceChildren(host)
  const ends = new AbortController()
  let shown: { x: number; signal: AbortSignal } | undefined
  whileResting(host, ({ x }, signal) => (shown = { x, signal }), ends.signal)
  const move = (x: number, pointerType = 'mouse', buttons = 0) =>
    host.dispatchEvent(
      Object.assign(new MouseEvent('pointermove', { bubbles: true, clientX: x, buttons }), { pointerType }),
    )
  return {
    host,
    move,
    ends,
    isShown: () => !!shown && !shown.signal.aborted,
    at: () => shown?.x,
    why: () => shown?.signal.reason,
  }
}

it('waits until the mouse rests, and shows nothing while it moves', () => {
  const { move, isShown, at } = open()
  for (let x = 0; x < 100; x += 10) {
    move(x)
    vi.advanceTimersByTime(200)
  }
  expect(isShown()).toBe(false)
  vi.advanceTimersByTime(300)
  expect(isShown()).toBe(true)
  expect(at()).toBe(90)
  // A hand is never quite still.
  move(92)
  expect(isShown()).toBe(true)
  move(110)
  expect(isShown()).toBe(false)
  vi.advanceTimersByTime(500)
  expect(at()).toBe(110)
})

it.each(['keydown', 'pointerdown', 'scroll', 'wheel'])(
  'goes away with a %s, also before it shows',
  (type) => {
    const { host, move, isShown, why } = open()
    move(10)
    vi.advanceTimersByTime(500)
    expect(isShown()).toBe(true)
    const event = new Event(type, { bubbles: true })
    host.dispatchEvent(event)
    expect(isShown()).toBe(false)
    expect(why()).toBe(event)
    move(40)
    vi.advanceTimersByTime(200)
    host.dispatchEvent(new Event(type, { bubbles: true }))
    vi.advanceTimersByTime(500)
    expect(isShown()).toBe(false)
  },
)

it('is not for a finger or while a button is pressed, and ends with its part of the page', () => {
  const { host, move, ends, isShown } = open()
  move(10, 'touch')
  vi.advanceTimersByTime(500)
  move(30, 'mouse', 1)
  vi.advanceTimersByTime(500)
  expect(isShown()).toBe(false)
  move(50)
  vi.advanceTimersByTime(500)
  host.dispatchEvent(new Event('pointerleave'))
  expect(isShown()).toBe(false)
  move(80)
  vi.advanceTimersByTime(500)
  ends.abort()
  expect(isShown()).toBe(false)
})
