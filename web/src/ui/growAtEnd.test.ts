// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { growAtEnd } from './growAtEnd'

const sheet = document.body.appendChild(document.createElement('div'))
sheet.innerHTML = '<header></header><div style="overflow-y: auto"><p></p></div>'
const [header, list] = sheet.children
Object.defineProperties(list, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } })
const grow = vi.fn()
growAtEnd(sheet, grow)

beforeEach(() => {
  grow.mockClear()
  sheet.removeAttribute('data-expanded')
})

/** Swipes from one place to the next with one finger, or more. */
function swipe(target: Element, places: [x: number, y: number][], fingers = 1) {
  places.forEach(([clientX, clientY], index) => {
    const event = new Event(index ? 'touchmove' : 'touchstart', { bubbles: true })
    target.dispatchEvent(Object.assign(event, { touches: Array(fingers).fill({ clientX, clientY }) }))
  })
}
const up: [number, number][] = [
  [100, 400],
  [102, 380],
  [104, 300],
]
const text = list.firstElementChild!

it('grows once when a swipe goes on from the end', () => {
  list.scrollTop = 600
  swipe(text, up)
  expect(grow).toHaveBeenCalledOnce()
})

it('only scrolls from anywhere else, also when that swipe reaches the end', () => {
  for (const place of [0, 300]) {
    list.scrollTop = place
    swipe(text, up.slice(0, 1))
    list.scrollTop = 600
    text.dispatchEvent(
      Object.assign(new Event('touchmove', { bubbles: true }), { touches: [{ clientX: 100, clientY: 200 }] }),
    )
  }
  expect(grow).not.toHaveBeenCalled()
})

it('leaves every other swipe alone', () => {
  list.scrollTop = 600
  const down: [number, number][] = [
    [100, 300],
    [100, 400],
  ]
  const aside: [number, number][] = [
    [100, 400],
    [200, 380],
  ]
  swipe(text, down)
  swipe(text, aside)
  swipe(text, up, 2)
  // The drawer follows the finger on the header itself.
  swipe(header, up)
  sheet.setAttribute('data-expanded', '')
  swipe(text, up)
  expect(grow).not.toHaveBeenCalled()
})
