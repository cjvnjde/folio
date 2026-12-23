import { afterEach, expect, it, vi } from 'vitest'
import { limited } from './http'

afterEach(() => vi.restoreAllMocks())

it('gives a request the time its bytes need on a slow connection', () => {
  const limit = vi.spyOn(AbortSignal, 'timeout')
  limited()
  limited(undefined, 64 * 1024 ** 2)
  const [[small], [large]] = limit.mock.calls
  expect(small).toBe(120_000)
  expect(large).toBeGreaterThan(30 * 60_000)
})

it('still ends when the caller gives up', () => {
  const controller = new AbortController()
  const signal = limited(controller.signal)
  expect(signal.aborted).toBe(false)
  controller.abort()
  expect(signal.aborted).toBe(true)
})
