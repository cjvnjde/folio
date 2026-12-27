import { beforeEach, expect, it, vi } from 'vitest'
import { ApiError, suggestWords } from '../api'
import { notify } from '../ui/Toasts'
import { nextWordsFor } from './nextWords'

vi.mock('../api', async (load) => ({ ...(await load<object>()), suggestWords: vi.fn() }))
vi.mock('../ui/Toasts', () => ({ notify: vi.fn() }))
beforeEach(() => void vi.clearAllMocks())

const { signal } = new AbortController()
const ask = nextWordsFor('one/model', () => 'a'.repeat(300))

it('sends the title with the text, but no endless one', async () => {
  vi.mocked(suggestWords).mockResolvedValueOnce(' two')
  expect(await ask('one', '', signal)).toBe(' two')
  expect(suggestWords).toHaveBeenCalledWith({ title: 'a'.repeat(200), before: 'one', after: '' }, signal)
})

it('says once for a model that it does not work, and again only after it did', async () => {
  const fail = async (words = ask) => {
    vi.mocked(suggestWords).mockRejectedValueOnce(new ApiError('No credit.', 502))
    await expect(words('one', '', signal)).rejects.toThrow('No credit.')
  }
  await fail()
  await fail()
  expect(vi.mocked(notify).mock.calls).toEqual([['No suggested words. No credit.']])
  vi.mocked(suggestWords).mockResolvedValueOnce('')
  await ask('one', '', signal)
  await fail()
  expect(notify).toHaveBeenCalledTimes(2)
  // Another one that was chosen instead.
  await fail(nextWordsFor('other/model', () => ''))
  expect(notify).toHaveBeenCalledTimes(3)
})

it('says nothing without a connection, or when nobody waits any more', async () => {
  vi.mocked(suggestWords).mockResolvedValueOnce('')
  await ask('one', '', signal)
  vi.mocked(suggestWords).mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await expect(ask('one', '', signal)).rejects.toThrow()
  vi.mocked(suggestWords).mockRejectedValueOnce(new ApiError('Late', 502))
  await expect(ask('one', '', AbortSignal.abort())).rejects.toThrow()
  expect(notify).not.toHaveBeenCalled()
})
