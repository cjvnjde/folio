// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { Session } from '../session/session'
import { SpellChecker } from '../spelling/spellChecker'
import { renderHook } from '../ui/testing'
import { parsePreferences, type Preferences } from './preferences'
import { useSpelling } from './useSpelling'

vi.stubGlobal('fetch', async () => Response.json({ words: [] }))
vi.stubGlobal('navigator', { languages: ['en-US'] })

async function open(change: Partial<Preferences>, touch = false) {
  const prefs = { ...parsePreferences({}, true), ...change }
  const hook = renderHook(
    (props: { prefs: Preferences; touch: boolean }) =>
      useSpelling({ trusted: false } as Session, props.prefs, props.touch),
    { prefs, touch },
  )
  // The words of the server arrive.
  await act(async () => {})
  return { ...hook, prefs }
}

it('checks the languages of the browser at first', async () => {
  const { result, unmount } = await open({})
  expect(result.current).toBeInstanceOf(SpellChecker)
  unmount()
})

it('leaves it to a phone, and to the browser without a language', async () => {
  expect((await open({}, true)).result.current).toBe('browser')
  expect((await open({ spellingLanguages: [] })).result.current).toBe('browser')
  expect(document.documentElement.spellcheck).toBe(true)
})

it('takes another checker for other languages, and none when it is off', async () => {
  const { result, rerender, prefs } = await open({ spellingLanguages: ['en'] })
  const first = result.current
  rerender({ prefs: { ...prefs, spellingLanguages: ['en', 'fr'] }, touch: false })
  expect(result.current).toBeInstanceOf(SpellChecker)
  expect(result.current).not.toBe(first)
  rerender({ prefs: { ...prefs, spelling: false }, touch: false })
  expect(result.current).toBe('off')
  expect(document.documentElement.spellcheck).toBe(false)
})
