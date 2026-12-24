import { afterEach, expect, it, vi } from 'vitest'
import { getHistory } from './vault'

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
