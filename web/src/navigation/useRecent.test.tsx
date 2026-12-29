// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import { keepState, stateEntries } from '../sync/appState'
import { fromDevice } from '../sync/testing'
import { renderHook } from '../ui/testing'
import { useRecent } from './useRecent'

const day = (n: number) => `2026-01-0${n}T00:00:00Z`
const note = (id: string, edited: number, more?: Partial<Entry>): Entry => ({
  id,
  path: `${id}.md`,
  kind: 'note',
  revision: 1,
  size: 1,
  hash: '',
  editedAt: day(edited),
  ...more,
})
const entries = [note('a', 1), note('b', 2), note('c', 3), note('f', 9, { kind: 'folder', path: 'F' })]

function recent(active: string, start = entries) {
  const paths = (list: Entry[]) => list.map((entry) => entry.path)
  const { rerender, ...hook } = renderHook(
    (props: { entries: Entry[]; active: string }) => {
      const { recent, latest } = useRecent(props.entries, props.active)
      return { recent: paths(recent), latest: paths(latest) }
    },
    { entries: start, active },
  )
  return { ...hook, show: (active: string, now = start) => rerender({ entries: now, active }) }
}

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ now: Date.parse(day(5)) })
})

it('keeps the open note where it is, and puts a note first when it closes', () => {
  const { result, show } = recent('a')
  expect(result.current.recent).toEqual(['c.md', 'b.md', 'a.md'])
  show('b')
  expect(result.current.recent).toEqual(['a.md', 'b.md', 'c.md'])
  // Back and forth between two notes moves nothing.
  show('a')
  expect(result.current.recent).toEqual(['a.md', 'b.md', 'c.md'])
  // No other note takes its place, for example on the way to a canvas.
  show('')
  expect(result.current.recent).toEqual(['a.md', 'b.md', 'c.md'])
  show('c')
  expect(result.current.recent).toEqual(['a.md', 'b.md', 'c.md'])
  show('')
  expect(result.current.recent).toEqual(['c.md', 'a.md', 'b.md'])
})

it('stays still until a note closes, whatever is edited', () => {
  const { result, show } = recent('a')
  const edited = [note('a', 6), note('b', 7), entries[2], note('new', 8)]
  show('a', edited)
  expect(result.current.recent).toEqual(['c.md', 'b.md', 'a.md'])
  show('c', edited)
  expect(result.current.recent).toEqual(['c.md', 'a.md', 'new.md', 'b.md'])
})

it('never pushes out the note that opens', () => {
  const many = [1, 2, 3, 4, 5, 6].map((n) => note(`n${n}`, 1))
  const { result, show } = recent('n6', many)
  expect(result.current.recent).toEqual(['n1.md', 'n2.md', 'n3.md', 'n4.md'])
  show('n4')
  expect(result.current.recent).toEqual(['n6.md', 'n1.md', 'n2.md', 'n4.md'])
  // One that is not in the list waits until it closes.
  show('n5')
  expect(result.current.recent).toEqual(['n4.md', 'n6.md', 'n1.md', 'n2.md'])
  show('')
  expect(result.current.recent).toEqual(['n5.md', 'n4.md', 'n6.md', 'n1.md'])
})

it('waits for the notes to load', () => {
  const { result, show } = recent('a', [])
  expect(result.current.recent).toEqual([])
  show('a', entries)
  expect(result.current.recent).toEqual(['c.md', 'b.md', 'a.md'])
})

it('has the latest order without the open note for the search', () => {
  const { result, show } = recent('a')
  expect(result.current.latest).toEqual(['c.md', 'b.md'])
  vi.setSystemTime(Date.parse(day(6)))
  show('b')
  expect(result.current.latest).toEqual(['a.md', 'c.md'])
  // Another device goes on with a note.
  show('b', [entries[0], entries[1], note('c', 7)])
  expect(result.current.latest).toEqual(['c.md', 'a.md'])
})

it('goes by when a note was left, not by when it was opened', () => {
  const { result, show } = recent('a')
  vi.setSystemTime(Date.parse(day(8)))
  show('b', [entries[0], entries[1], note('c', 7)])
  expect(result.current.latest).toEqual(['a.md', 'c.md'])
})

it('follows a rename and leaves out what is in the trash', () => {
  const { result, show } = recent('a')
  show('b')
  show('b', [note('a', 1, { path: 'Plans/New.md' }), entries[1], note('c', 3, { deleted: true })])
  expect(result.current).toEqual({ recent: ['Plans/New.md', 'b.md'], latest: ['Plans/New.md'] })
})

it('remembers between visits, whatever is stored', () => {
  const first = recent('a')
  first.show('b')
  vi.setSystemTime(Date.parse(day(6)))
  first.unmount()
  expect(recent('c').result.current.recent).toEqual(['b.md', 'a.md', 'c.md'])
  keepState('opened:b', 'yesterday')
  keepState('opened:a', undefined)
  expect(recent('').result.current.recent).toEqual(['c.md', 'b.md', 'a.md'])
})

it('counts what was opened on another device, once a note closes', async () => {
  const { result, show } = recent('c')
  expect(result.current.latest).toEqual(['b.md', 'a.md'])
  await act(() => fromDevice({ name: 'opened', entry: 'a', value: String(Date.parse(day(6))) }))
  expect(result.current).toEqual({ recent: ['c.md', 'b.md', 'a.md'], latest: ['a.md', 'b.md'] })
  show('')
  expect(result.current.recent).toEqual(['c.md', 'a.md', 'b.md'])
})

it('forgets when it opened the oldest of very many', () => {
  for (let n = 0; n < 120; n++) keepState(`opened:n${n}`, Date.parse(day(1)) + n)
  recent('a')
  const kept = stateEntries('opened')
  expect(kept).toHaveLength(100)
  expect(kept).toContain('n119')
  expect(kept).not.toContain('n20')
})

it('leaves out what the owner hid, and still keeps the open note where it is', () => {
  const hides = ({ id }: Entry) => id === 'c'
  const { result, rerender } = renderHook(
    ({ active }: { active: string }) => useRecent(entries, active, hides),
    { active: 'a' },
  )
  const ids = () => result.current.recent.map(({ id }) => id)
  expect(ids()).toEqual(['b', 'a'])
  rerender({ active: 'c' })
  expect(ids()).toEqual(['a', 'b'])
  rerender({ active: 'b' })
  expect(ids()).toEqual(['a', 'b'])
  // Search has all of them.
  expect(result.current.latest.map(({ id }) => id)).toContain('c')
})

it('brings back what is not left out any more, without moving the others', () => {
  const none = () => false
  const { result, rerender } = renderHook(
    ({ active, hides }: { active: string; hides: (entry: Entry) => boolean }) =>
      useRecent(entries, active, hides),
    { active: 'a', hides: ({ id }: Entry) => id === 'b' || id === 'a' },
  )
  const ids = () => result.current.recent.map(({ id }) => id)
  expect(ids()).toEqual(['c'])
  // It is before the notes that were open earlier.
  rerender({ active: 'a', hides: ({ id }: Entry) => id === 'a' })
  expect(ids()).toEqual(['c', 'b'])
  rerender({ active: 'a', hides: none })
  expect(ids()).toEqual(['a', 'c', 'b'])
  rerender({ active: 'a', hides: ({ id }: Entry) => id === 'c' })
  expect(ids()).toEqual(['a', 'b'])
  rerender({ active: 'a', hides: none })
  expect(ids()).toEqual(['a', 'c', 'b'])
})
