import { expect, it, vi } from 'vitest'
import { abortable } from './abortable'

it('passes on what the work gives', async () => {
  const { signal } = new AbortController()
  const removed = vi.spyOn(signal, 'removeEventListener')
  expect(await abortable(Promise.resolve('done'), signal)).toBe('done')
  await expect(abortable(Promise.reject(new Error('Offline')), signal)).rejects.toThrow('Offline')
  expect(removed).toHaveBeenCalledTimes(2)
})

it('stops waiting as soon as the signal aborts', async () => {
  const controller = new AbortController()
  const { signal } = controller
  const waiting = abortable(new Promise(() => {}), signal)
  controller.abort()
  await expect(waiting).rejects.toBe(signal.reason)
  await expect(abortable(Promise.resolve('late'), signal)).rejects.toBe(signal.reason)
})
