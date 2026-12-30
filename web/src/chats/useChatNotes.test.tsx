// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it } from 'vitest'
import type { Entry } from '../api'
import { renderHook } from '../ui/testing'
import { forgetNotes, joinNotes, useChatNotes } from './useChatNotes'

beforeEach(() => localStorage.clear())

const file = (path: string): Entry => ({ id: path, path, kind: 'note', revision: 1, size: 1, hash: path })

const many = Array.from({ length: 25 }, (_, at) => `Note ${at}.md`)
const entries = ['A.md', 'B.md', 'C.md', ...many].map((path) => file(path))

function row(open?: string, beside = true, chat = 'c') {
  const { rerender, result } = renderHook(
    (props: { chat: string; beside: boolean; open?: string; entries: typeof entries }) =>
      useChatNotes(props.chat, props.entries, props.beside, props.open),
    { chat, beside, open, entries },
  )
  const show = (open?: string, changes = {}) => rerender({ chat, beside, open, entries, ...changes })
  return { result, show, paths: () => result.current.notes.map(({ path }) => path) }
}

it('keeps what was opened beside a chat, in the order it came', () => {
  const { paths, show, result } = row('A.md')
  show('B.md')
  show('A.md')
  expect(paths()).toEqual(['A.md', 'B.md'])
  expect(result.current.last!.path).toBe('A.md')
  act(() => result.current.leave('A.md'))
  expect(paths()).toEqual(['B.md'])
  // Each chat has its own, which are still there later.
  expect(row('C.md', true, 'other').paths()).toEqual(['C.md'])
  expect(row(undefined, false).paths()).toEqual(['B.md'])
})

it('adds nothing while the chat is not beside the page', () => {
  const { paths, show } = row('A.md', false)
  show('B.md')
  expect(paths()).toEqual([])
})

it('starts with the note that the owner came from, and has none after the chat was deleted', () => {
  joinNotes('c', 'A.md')
  expect(row('B.md').paths()).toEqual(['A.md', 'B.md'])
  forgetNotes('c')
  expect(row(undefined).paths()).toEqual([])
})

it('shows no notes that are gone, and the last ones of many', () => {
  const { paths, show, result } = row('A.md')
  show('B.md')
  show('B.md', { entries: entries.map((one) => (one.id === 'B.md' ? { ...one, deleted: true } : one)) })
  expect(paths()).toEqual(['A.md'])
  expect(result.current.last!.path).toBe('A.md')
  for (const path of many) show(path)
  expect(paths()).toEqual(many.slice(-20))
})

it('does not overwrite last with a stale closure when leaving a note', () => {
  const { show, result } = row('A.md')
  show('B.md')
  const staleLeave = result.current.leave
  show('A.md')
  act(() => staleLeave('B.md'))
  expect(result.current.last!.path).toBe('A.md')
  expect(result.current.notes.map(({ path }) => path)).toEqual(['A.md'])
})
