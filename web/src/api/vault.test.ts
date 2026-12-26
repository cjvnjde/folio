import { afterEach, expect, it, vi } from 'vitest'
import { fetchAsset, getHistory } from './vault'
import type { Entry } from './wire/vault'

afterEach(() => vi.restoreAllMocks())

it('puts the texts of a compact history together', async () => {
  const answer = [
    { revision: 6, text: 'Tea 🍵 and cake' },
    { revision: 5, sharedStart: 15 },
    { revision: 4, text: '🍶', sharedStart: 4, sharedEnd: 9 },
    { revision: 3, sharedStart: 3 },
    { revision: 2 },
    { revision: 1, text: 'New' },
  ]
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(answer))
  expect(await getHistory('note', 7)).toEqual([
    { revision: 6, text: 'Tea 🍵 and cake' },
    { revision: 5, text: 'Tea 🍵 and cake' },
    { revision: 4, text: 'Tea 🍶 and cake' },
    { revision: 3, text: 'Tea' },
    { revision: 2 },
    { revision: 1, text: 'New' },
  ])
  expect(fetch.mock.calls[0][0]).toBe('/api/files/note/history?compact=1&before=7')
})

it('knows the version of a file behind a proxy that packs it', async () => {
  const entry = { id: 'file', hash: 'ab12', path: 'Costs.csv', size: 4 } as Entry
  const answer = (tag: string) =>
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('a;b\n', { headers: { ETag: tag } }))
  // As the server sends it, and what nginx and Caddy make of that when they compress.
  for (const tag of ['"ab12"', 'W/"ab12"', '"ab12-gzip"']) {
    answer(tag)
    expect((await fetchAsset(entry)).size).toBe(4)
  }
  answer('"cd34"')
  await expect(fetchAsset(entry)).rejects.toThrow('Costs.csv changed during download.')
  // An upload that the server has not confirmed has no hash yet.
  await expect(fetchAsset({ ...entry, hash: '' })).rejects.toThrow('Costs.csv changed during download.')
})
