// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fileDrop } from './fileDrop'

const picture = new File(['png'], 'image.png', { type: 'image/png' })
let root: HTMLElement
let stop: () => void
const calls: string[] = []
const receive = vi.fn(() => calls.push('receive'))
const leave = vi.fn(() => calls.push('leave'))
const over = vi.fn(() => true)

function send(type: string, target: Element = root, types = ['Files'], files = [picture]) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { types, files, dropEffect: 'none' } })
  target.dispatchEvent(event)
  return event
}

beforeEach(() => {
  vi.useFakeTimers()
  root = document.createElement('div')
  document.body.append(root)
  stop = fileDrop(root, { receive, over, leave })
})
afterEach(() => {
  stop()
  root.remove()
  calls.length = 0
  over.mockReturnValue(true)
  vi.clearAllMocks()
  vi.useRealTimers()
})

it('gives the files away before it says that they are gone', () => {
  send('dragover')
  expect(over).toHaveBeenCalledOnce()
  expect(send('drop').defaultPrevented).toBe(true)
  expect(calls).toEqual(['receive', 'leave'])
  expect(receive).toHaveBeenCalledWith([picture], expect.any(Event))
})
it('frames the surface only when nothing else shows where files go', () => {
  send('dragover')
  expect(root.classList).not.toContain('is-dropping')
  over.mockReturnValue(false)
  send('dragover')
  expect(root.classList).toContain('is-dropping')
  send('dragleave')
  expect(root.classList).not.toContain('is-dropping')
  expect(leave).toHaveBeenCalledOnce()
})
it('ends with Escape, a drop elsewhere, or when the browser says nothing any more', () => {
  send('dragover')
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(leave).toHaveBeenCalledTimes(1)
  send('dragover')
  send('drop', document.body)
  expect(leave).toHaveBeenCalledTimes(2)
  send('dragover')
  vi.advanceTimersByTime(700)
  send('dragover')
  vi.advanceTimersByTime(700)
  expect(leave).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(200)
  expect(leave).toHaveBeenCalledTimes(3)
  expect(receive).not.toHaveBeenCalled()
})
it('leaves everything but files alone, and all keys while there are none', () => {
  expect(send('dragover', root, ['text/plain'], []).defaultPrevented).toBe(false)
  const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  document.body.dispatchEvent(key)
  expect(key.defaultPrevented).toBe(false)
  expect(over).not.toHaveBeenCalled()
  expect(leave).not.toHaveBeenCalled()
})
