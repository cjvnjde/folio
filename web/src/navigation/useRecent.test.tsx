// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import { renderHook } from '../ui/testing'
import { organize } from './tree'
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
  const use = (props: { entries: Entry[]; active: string }) =>
    useRecent('opened', organize(props.entries, ''), props.active).map((entry) => entry.path)
  return renderHook(use, { entries: start, active })
}

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ now: Date.parse(day(5)) })
})

it('puts notes opened here among those edited anywhere', () => {
  const { result, rerender } = recent('a')
  expect(result.current).toEqual(['c.md', 'b.md'])
  vi.setSystemTime(Date.parse(day(6)))
  rerender({ entries, active: 'b' })
  expect(result.current).toEqual(['a.md', 'c.md'])
  // Another device goes on with a note.
  const edited = [entries[0], entries[1], note('c', 7)]
  rerender({ entries: edited, active: 'b' })
  expect(result.current).toEqual(['c.md', 'a.md'])
})

it('goes by when a note was left, not by when it was opened', () => {
  const { result, rerender } = recent('a')
  vi.setSystemTime(Date.parse(day(8)))
  rerender({ entries: [entries[0], entries[1], note('c', 7)], active: 'b' })
  expect(result.current).toEqual(['a.md', 'c.md'])
})

it('follows a rename and leaves out what is in the trash', () => {
  const { result, rerender } = recent('a')
  rerender({ entries, active: 'b' })
  rerender({
    entries: [note('a', 1, { path: 'Plans/New.md' }), entries[1], note('c', 3, { deleted: true })],
    active: 'b',
  })
  expect(result.current).toEqual(['Plans/New.md'])
})

it('remembers between visits, whatever is stored', () => {
  const first = recent('a')
  first.rerender({ entries, active: 'b' })
  vi.setSystemTime(Date.parse(day(6)))
  first.unmount()
  expect(recent('c').result.current).toEqual(['b.md', 'a.md'])
  localStorage.setItem('opened', '{"a":')
  expect(recent('').result.current).toEqual(['c.md', 'b.md', 'a.md'])
})
