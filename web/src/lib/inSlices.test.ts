import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inSlices } from './inSlices'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

// Each item takes 4 ms.
const items = [1, 2, 3, 4, 5, 6, 7]
const working = (done: number[]) => (item: number) => {
  vi.setSystemTime(Date.now() + 4)
  vi.spyOn(performance, 'now').mockReturnValue(Date.now())
  done.push(item)
}

it('gives the page a turn after every few items', async () => {
  const done: number[] = []
  const turns = vi.spyOn(globalThis, 'setTimeout')
  vi.spyOn(performance, 'now').mockReturnValue(Date.now())
  const finished = inSlices(items, working(done))
  expect(done).toEqual([1, 2, 3])
  await vi.runAllTimersAsync()
  await finished
  expect(done).toEqual(items)
  expect(turns).toHaveBeenCalledTimes(2)
})

it('stops when nobody waits for the result', async () => {
  const done: number[] = []
  const controller = new AbortController()
  vi.spyOn(performance, 'now').mockReturnValue(Date.now())
  const finished = inSlices(items, working(done), controller.signal).catch((error) => error.name)
  controller.abort()
  await vi.advanceTimersToNextTimerAsync()
  expect(await finished).toBe('AbortError')
  expect(done).toEqual([1, 2, 3])
})
