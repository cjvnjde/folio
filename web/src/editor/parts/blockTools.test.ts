// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { copyButton } from './blockTools'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.body.replaceChildren()
})

it('shows Copied for a moment and resets while the button is still in the page', async () => {
  vi.useFakeTimers()
  const writeText = vi.fn(async () => {})
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }))

  const button = copyButton('code', () => 'hello', vi.fn())
  document.body.append(button)
  button.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(button.title).toBe('Copied')

  vi.advanceTimersByTime(1500)
  expect(button.title).toBe('Copy code')
})

it('does not relabel a detached copy button when its timer fires', async () => {
  vi.useFakeTimers()
  const writeText = vi.fn(async () => {})
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }))

  const button = copyButton('code', () => 'hello', vi.fn())
  document.body.append(button)
  button.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(button.title).toBe('Copied')

  button.remove()
  vi.stubGlobal('document', undefined)
  expect(() => vi.advanceTimersByTime(1500)).not.toThrow()
  expect(button.title).toBe('Copied')
})
