// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Session } from '../session/session'
import { SpellChecker } from '../spelling/spellChecker'
import { renderHook } from '../ui/testing'
import { parsePreferences, type Preferences } from './preferences'
import { useSpelling } from './useSpelling'

const german = { id: 'a1', name: 'German' }
const server = { dictionaries: [german] }
const asked = vi.fn()
vi.stubGlobal('fetch', async (path: string) => {
  asked(path)
  return Response.json(path === '/api/dictionaries' ? server.dictionaries : { words: [] })
})
vi.stubGlobal('navigator', { languages: ['en-US'] })

beforeEach(() => asked.mockClear())

async function open(change: Partial<Preferences>, { touch = false, inSettings = false } = {}) {
  const prefs = { ...parsePreferences({}, true), ...change }
  const hook = renderHook(
    (prefs: Preferences) => useSpelling({ trusted: false } as Session, prefs, touch, inSettings),
    prefs,
  )
  // The words of the server arrive.
  await act(async () => {})
  return { ...hook, prefs }
}

it('checks the languages of the browser at first', async () => {
  const { result, unmount } = await open({})
  expect(result.current.spelling).toBeInstanceOf(SpellChecker)
  // Nobody asks for dictionaries that are not in use.
  expect(asked.mock.calls).toEqual([['/api/words']])
  unmount()
})

it('leaves it to a phone, and to the browser without a language', async () => {
  expect((await open({}, { touch: true })).result.current.spelling).toBe('browser')
  expect((await open({ spellingLanguages: [] })).result.current.spelling).toBe('browser')
  expect(document.documentElement.spellcheck).toBe(true)
})

it('takes another checker for other languages, and none when it is off', async () => {
  const { result, rerender, prefs } = await open({ spellingLanguages: ['en'] })
  const first = result.current.spelling
  rerender({ ...prefs, spellingLanguages: ['en', 'en-gb'] })
  expect(result.current.spelling).toBeInstanceOf(SpellChecker)
  expect(result.current.spelling).not.toBe(first)
  rerender({ ...prefs, spelling: false })
  expect(result.current.spelling).toBe('off')
  expect(document.documentElement.spellcheck).toBe(false)
})

it('checks with an uploaded dictionary while the server has it', async () => {
  const { result } = await open({ spellingLanguages: [german.id] })
  expect(result.current.spelling).toBeInstanceOf(SpellChecker)
  expect(result.current.dictionaries.list).toEqual([german])
  server.dictionaries = []
  await act(async () => void window.dispatchEvent(new Event('online')))
  expect(result.current.spelling).toBe('browser')
  server.dictionaries = [german]
})

it('looks for uploaded dictionaries when the settings open', async () => {
  const { result } = await open({ spellingLanguages: ['en'] }, { inSettings: true })
  expect(result.current.dictionaries.list).toEqual([german])
})
