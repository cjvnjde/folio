// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { renderHook } from '../ui/testing'
import { useFollowLog } from './useFollowLog'

afterEach(() => vi.unstubAllGlobals())

/** An open chat with 1000 pixels of messages. */
function log(...content: HTMLElement[]) {
  let resized = () => {}
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback
      }
      observe() {}
      disconnect() {}
    },
  )
  const size = { height: 400, top: 0 }
  const el = document.createElement('div')
  el.append(...content)
  const most = () => 1000 - size.height
  Object.defineProperties(el, {
    clientHeight: { get: () => size.height },
    scrollHeight: { get: () => 1000 },
    scrollTop: {
      get: () => size.top,
      set(top: number) {
        size.top = Math.min(top, most())
      },
    },
  })
  renderHook(() => useFollowLog({ current: el }, 'chat', undefined, []), undefined)
  const scrolled = () => act(() => void el.dispatchEvent(new Event('scroll')))
  return { el, size, resized: () => act(() => resized()), scrolled }
}

it('stays at the end while the panel unfolds', () => {
  const { el, size, resized, scrolled } = log()
  expect(el.scrollTop).toBe(600)
  // The browser tells of the scrolling first, and then of the new height.
  size.height = 300
  scrolled()
  resized()
  expect(el.scrollTop).toBe(700)
})

it('leaves the reader where they scrolled to', () => {
  const { el, size, resized, scrolled } = log()
  el.scrollTop = 200
  scrolled()
  size.height = 300
  resized()
  expect(el.scrollTop).toBe(200)
})

it('shows a question without room from its start, also when its pictures come later', () => {
  let height = 100
  const question = document.createElement('div')
  question.className = 'ai-question'
  const { el, size, resized } = log(question)
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 50))
  vi.spyOn(question, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 50 + 450 - size.top, 300, height),
  )
  resized()
  expect(el.scrollTop).toBe(600)
  height = 500
  resized()
  expect(el.scrollTop).toBe(450 - 12)
})
