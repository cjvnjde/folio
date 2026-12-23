// @vitest-environment jsdom
import { act } from 'react'
import { expect, it } from 'vitest'
import type { Entry } from '../api'
import { renderHook } from '../ui/testing'
import { organize, visibleRows } from './tree'
import { usePicks } from './usePicks'

const notes = ['A.md', 'B.md', 'C.md', 'D.md']
const vault = (paths: string[]) =>
  organize(
    paths.map((path): Entry => ({ id: path, path, kind: 'note', hash: '', revision: 1, size: 0 })),
    '',
  )
const picks = (active: string) =>
  renderHook((paths: string[]) => {
    const tree = vault(paths)
    return usePicks(tree, visibleRows(tree, new Set()), active)
  }, notes)

it('adds to the open note, and picks a range from the last click', () => {
  const { result, unmount } = picks('A.md')
  act(() => result.current.toggle('C.md'))
  expect([...result.current.picked]).toEqual(['A.md', 'C.md'])
  act(() => result.current.pickTo(3))
  expect([...result.current.picked]).toEqual(['C.md', 'D.md'])
  act(() => result.current.start('B.md'))
  expect(result.current.picked.size).toBe(0)
  act(() => result.current.pickAlong(1, 2))
  act(() => result.current.pickAlong(2, 3))
  expect([...result.current.picked]).toEqual(['B.md', 'C.md', 'D.md'])
  unmount()
})

it('lets a picked entry stand for all that still exist', () => {
  const { result, rerender, unmount } = picks('')
  act(() => result.current.pickAll())
  rerender(['A.md', 'B.md'])
  expect(result.current.group('B.md').map((entry) => entry.path)).toEqual(['A.md', 'B.md'])
  act(() => result.current.clear())
  expect(result.current.group('B.md').map((entry) => entry.path)).toEqual(['B.md'])
  unmount()
})
