// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it } from 'vitest'
import type { Entry } from '../api'
import { keepState, stateEntries } from '../sync/appState'
import { fromDevice } from '../sync/testing'
import { renderHook } from '../ui/testing'
import { organize } from './tree'
import { useExpanded } from './useExpanded'

const folder = (id: string): Entry => ({ id, path: id, kind: 'folder', revision: 1, size: 0, hash: '' })
const [a, b, c] = ['a', 'b', 'c'].map(folder)
const tree = organize([a, b, c], 'attachments')
const tab = () => renderHook(() => useExpanded(tree), undefined).result

beforeEach(() => localStorage.clear())

it('keeps the folders that another tab opened and closed', () => {
  keepState('folder:a', true)
  const [one, two] = [tab(), tab()]
  act(() => one.current.toggle(b))
  act(() => one.current.toggle(a))
  act(() => two.current.toggle(c))
  expect(stateEntries('folder').sort()).toEqual(['b', 'c'])
  expect([...two.current.expanded]).toEqual(['a', 'c'])
})

it('opens and closes the folders of another device, and leaves its own', async () => {
  const one = tab()
  act(() => one.current.toggle(a))
  await act(() => fromDevice({ name: 'folder', entry: 'b', value: 'true' }))
  expect([...one.current.expanded]).toEqual(['a', 'b'])
  await act(() => fromDevice({ name: 'folder', entry: 'a' }))
  expect([...one.current.expanded]).toEqual(['b'])
  act(() => one.current.collapse())
  expect(stateEntries('folder')).toEqual([])
})
