// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it } from 'vitest'
import { fromDevice } from '../sync/testing'
import { renderHook } from '../ui/testing'
import { usePreferences } from './usePreferences'

function tab() {
  const { result } = renderHook(() => usePreferences(true), undefined)
  return {
    prefs: () => result.current[0],
    change: (changes: Parameters<(typeof result.current)[1]>[0]) => act(() => result.current[1](changes)),
  }
}

const stored = () => Object.fromEntries(Object.entries<string>(localStorage))
// The browser tells the other tabs only.
const hear = (before: Record<string, string>) =>
  act(() => {
    for (const key of Object.keys(localStorage))
      if (before[key] !== localStorage[key])
        window.dispatchEvent(
          new StorageEvent('storage', { key, oldValue: before[key] ?? null, newValue: localStorage[key] }),
        )
  })

beforeEach(() => localStorage.clear())

it('keeps what another tab changed', () => {
  const [a, b] = [tab(), tab()]
  a.change({ theme: 'dark', width: 300, ai: { enabled: false } })
  b.change({ left: false })
  expect(tab().prefs()).toMatchObject({ theme: 'dark', width: 300, ai: { enabled: false }, left: false })
})

it('follows the settings of another tab, but not its panels', () => {
  const [a, b] = [tab(), tab()]
  b.change({ side: 'Comments' })
  let before = stored()
  a.change({ fontSize: 18, left: false, outline: true })
  hear(before)
  expect(b.prefs()).toMatchObject({ fontSize: 18, left: true, outline: false, side: 'Comments' })
  before = stored()
  a.change({ ai: { enabled: false } })
  hear(before)
  expect(b.prefs()).toMatchObject({ ai: { enabled: false }, side: null })
})

it('follows the settings and the panels of another device', async () => {
  const { prefs, change } = tab()
  change({ side: 'Comments', width: 300 })
  await act(() =>
    fromDevice(
      { name: 'prefs.left', value: 'false' },
      { name: 'prefs.chatHeight', value: '240' },
      { name: 'prefs.theme', value: '"dark"' },
      { name: 'prefs.fontSize', value: '"huge"' },
    ),
  )
  expect(prefs()).toMatchObject({ left: false, chatHeight: 240, theme: 'dark', fontSize: 0 })
  expect(prefs()).toMatchObject({ side: 'Comments', width: 300 })
  // A double-click on an edge brings back the usual size.
  await act(() => fromDevice({ name: 'prefs.chatHeight' }))
  expect(prefs().chatHeight).toBeUndefined()
})

it('starts each visit without a panel at the right', () => {
  tab().change({ side: 'Chat', outline: true })
  expect(tab().prefs()).toMatchObject({ side: null, outline: true })
})
