// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { renderHook } from '../../ui/testing'
import { drawnEvent } from './drawAnswer'
import type { Pending } from '../state/pageState'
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
  const size = { height: 400, top: 0, content: 1000, moves: 0 }
  const el = document.createElement('div')
  el.append(...content)
  const most = () => size.content - size.height
  Object.defineProperties(el, {
    clientHeight: { get: () => size.height },
    scrollHeight: { get: () => size.content },
    scrollTop: {
      get: () => size.top,
      set(top: number) {
        size.top = Math.min(top, most())
        size.moves++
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

const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))

it('stays at the end when something in an answer is drawn or loaded', async () => {
  const block = document.createElement('p')
  const { el, scrolled } = log(block)
  for (const event of [new Event(drawnEvent, { bubbles: true }), new Event('load')]) {
    el.scrollTop = 580
    block.dispatchEvent(event)
    await frame()
    expect(el.scrollTop).toBe(600)
  }
  el.scrollTop = 200
  scrolled()
  block.dispatchEvent(new Event(drawnEvent, { bubbles: true }))
  await frame()
  expect(el.scrollTop).toBe(200)
})

it('looks for the end once when much is drawn at a time', async () => {
  const block = document.createElement('p')
  const { el, size, scrolled } = log(block)
  size.moves = 0
  const draw = () => {
    size.content += 100
    block.dispatchEvent(new Event(drawnEvent, { bubbles: true }))
  }
  for (let i = 0; i < 5; i++) draw()
  // An earlier scroll is told of only now, with the end already further down.
  scrolled()
  await frame()
  expect(size.moves).toBe(1)
  expect(el.scrollTop).toBe(1100)
  // A reader who scrolls up in the meantime stays there.
  draw()
  el.scrollTop = 900
  scrolled()
  await frame()
  expect(el.scrollTop).toBe(900)
})

it('goes to the end again when Safari takes that back for its keyboard', () => {
  const { el, size, resized, scrolled } = log()
  size.height = 300
  resized()
  el.scrollTop = 600
  scrolled()
  expect(el.scrollTop).toBe(700)
  // Then the same place is one that the reader went to.
  el.scrollTop = 600
  scrolled()
  resized()
  expect(el.scrollTop).toBe(600)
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

/** A comment of the given height in a panel that shows 400 pixels. */
function comment(height: number) {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  document.body.innerHTML = `<aside class="comments-panel"><div class="ai-threads">
    <article class="ai-card"><div></div></article></div></aside>`
  const panel = document.querySelector('.ai-threads')!
  const card = panel.querySelector('.ai-card')!
  const size = { height }
  vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 400))
  vi.spyOn(card, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, -panel.scrollTop, 300, size.height),
  )
  const log = { current: card.querySelector('div') }
  const { rerender } = renderHook(
    (pending: Pending | undefined) => useFollowLog(log, 't', pending, []),
    undefined as Pending | undefined,
  )
  return { panel, size, rerender, scrolled: () => act(() => void panel.dispatchEvent(new Event('scroll'))) }
}

it('follows an answer in the panel of comments', () => {
  const { panel, size, rerender, scrolled } = comment(900)
  // It is read from its start.
  expect(panel.scrollTop).toBe(0)
  const pending = { controller: new AbortController() } as Pending
  rerender(pending)
  expect(panel.scrollTop).toBe(900 + 12 - 400)
  size.height = 1000
  rerender({ ...pending, stream: 'More' })
  expect(panel.scrollTop).toBe(1000 + 12 - 400)
  panel.scrollTop = 100
  scrolled()
  size.height = 1100
  rerender({ ...pending, stream: 'More text' })
  expect(panel.scrollTop).toBe(100)
})
