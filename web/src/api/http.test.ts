import { afterEach, expect, it, vi } from 'vitest'
import { fetchAsset, getTree, requestImage, type Entry, type ImageRequest } from '.'
import { limited, request } from './http'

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

it('says in plain words that there is no connection', async () => {
  // health.ts knows a lost connection by its TypeError.
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
  const error = await request('/api/session').catch((error: unknown) => error)
  expect(error).toBeInstanceOf(TypeError)
  expect(error).toHaveProperty('message', expect.stringContaining('The server cannot be reached.'))
})

it('says the same when the connection is lost within an answer', async () => {
  const body = () =>
    new ReadableStream({
      start: (stream) => stream.enqueue(new Uint8Array([91])),
      pull: (stream) => stream.error(new TypeError('network error')),
    })
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () => new Response(body(), { headers: { ETag: '"h"' } }),
  )
  const picture = { id: 'a', hash: 'h', path: 'a.png', size: 2 } as Entry
  for (const ask of [getTree, () => fetchAsset(picture), () => requestImage({} as ImageRequest)]) {
    const error = await ask().catch((error: unknown) => error)
    expect(error).toBeInstanceOf(TypeError)
    expect(error).toHaveProperty('message', expect.stringContaining('The server cannot be reached.'))
  }
})

it('leaves a request that was given up as it is', async () => {
  const stopped = new DOMException('Stopped', 'AbortError')
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(stopped)
  await expect(request('/api/session')).rejects.toBe(stopped)
})
