import { afterEach, expect, it, vi } from 'vitest'
import { readStored, readStoredJSON, store, storedKeys } from './storage'

afterEach(() => vi.unstubAllGlobals())

function memory() {
  const kept = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  })
}

it('keeps, reads and removes text and JSON', () => {
  memory()
  expect(readStored('width')).toBeNull()
  expect(store('width', '264')).toBe(true)
  expect(readStored('width')).toBe('264')
  store('open', JSON.stringify(['a']))
  expect(readStoredJSON('open')).toEqual(['a'])
  store('open', null)
  expect(readStoredJSON('open')).toBeNull()
})

it('ignores damaged JSON', () => {
  memory()
  store('open', '[1,')
  expect(readStoredJSON('open')).toBeNull()
})

it('goes on without storage', () => {
  // A browser that blocks storage throws as soon as anything touches it.
  const blocked = () => {
    throw new DOMException('Denied', 'SecurityError')
  }
  vi.stubGlobal('localStorage', new Proxy({}, { get: blocked, ownKeys: blocked }))
  expect(readStored('width')).toBeNull()
  expect(readStoredJSON('open')).toBeNull()
  expect(store('width', '1')).toBe(false)
  expect(store('width', null)).toBe(false)
  expect(storedKeys('w')).toEqual([])
})
