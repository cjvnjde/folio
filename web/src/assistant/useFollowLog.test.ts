// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { renderHook } from '../ui/testing'
import { useFollowLog } from './useFollowLog'

afterEach(() => vi.unstubAllGlobals())

/** An open chat with 1000 pixels of messages. */
function log() {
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
