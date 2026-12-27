// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it } from 'vitest'
import { renderHook } from '../ui/testing'
import { usePreferences } from './usePreferences'

const key = 'folio.v.preferences'
const stored = () => JSON.parse(localStorage.getItem(key)!)

function tab() {
  const { result } = renderHook(() => usePreferences('folio.v.', true), undefined)
  return {
    prefs: () => result.current[0],
    change: (changes: Parameters<(typeof result.current)[1]>[0]) => act(() => result.current[1](changes)),
    // The browser tells the other tabs only.
    hear: () => act(() => void window.dispatchEvent(new StorageEvent('storage', { key }))),
  }
}

beforeEach(() => localStorage.clear())

it('keeps what another tab changed', () => {
  const [a, b] = [tab(), tab()]
  a.change({ theme: 'dark', width: 300, ai: { enabled: false } })
  b.change({ left: false })
  expect(stored()).toMatchObject({ theme: 'dark', width: 300, ai: { enabled: false }, left: false })
})

it('follows the settings of another tab, but not its panels', () => {
  const [a, b] = [tab(), tab()]
  b.change({ side: 'Comments' })
  a.change({ fontSize: 18, left: false, outline: true })
  b.hear()
  expect(b.prefs()).toMatchObject({ fontSize: 18, left: true, outline: false, side: 'Comments' })
  a.change({ ai: { enabled: false } })
  b.hear()
  expect(b.prefs()).toMatchObject({ ai: { enabled: false }, side: null })
})
