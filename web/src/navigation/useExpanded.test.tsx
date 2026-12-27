// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it } from 'vitest'
import type { Entry } from '../api'
import { renderHook } from '../ui/testing'
import { organize } from './tree'
import { useExpanded } from './useExpanded'

const folder = (id: string): Entry => ({ id, path: id, kind: 'folder', revision: 1, size: 0, hash: '' })
const [a, b, c] = ['a', 'b', 'c'].map(folder)
const tree = organize([a, b, c], 'attachments')
const stored = () => JSON.parse(localStorage.getItem('open')!)

beforeEach(() => localStorage.clear())

it('keeps the folders that another tab opened and closed', () => {
  localStorage.setItem('open', '["a"]')
  const tab = () => renderHook(() => useExpanded('open', tree), undefined).result
  const [one, two] = [tab(), tab()]
  act(() => one.current.toggle(b))
  act(() => one.current.toggle(a))
  act(() => two.current.toggle(c))
  expect(stored()).toEqual(['b', 'c'])
  expect([...two.current.expanded]).toEqual(['a', 'c'])
})
