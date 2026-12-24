// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Entry, Hit } from '../api'
import type { Vault } from '../sync/types'
import { render, type } from '../ui/testing'
import { Finder } from './Finder'
import { organize } from './tree'

// jsdom has no modal dialogs.
vi.mock('../ui/Modal', () => ({ Modal: ({ children }: { children: ReactNode }) => children }))

const note = (path: string): Entry => ({ id: path, path, kind: 'note', revision: 1, size: 1, hash: '' })
const search = vi.fn<(query: string) => Hit[]>(() => [])

function open(paths: string[], recent = paths) {
  const entries = paths.map(note)
  const vault = {
    entries,
    online: true,
    search: async (query: string) => ({ hits: search(query), partial: false }),
  }
  const actions = { close: vi.fn(), onOpen: vi.fn(), onFolder: vi.fn(), onCreate: vi.fn() }
  render(
    <Finder
      tree={organize(entries, '')}
      vault={vault as unknown as Vault}
      recent={recent.map(note)}
      {...actions}
    />,
  )
  const input = document.querySelector('input')!
  return {
    ...actions,
    async type(value: string, wait = 200) {
      type(input, value)
      await act(() => vi.advanceTimersByTimeAsync(wait))
    },
    press(key: string) {
      act(() => void input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
    },
    results: () => [...document.querySelectorAll('[role=option] strong')].map((title) => title.textContent),
    marked: () => [...document.querySelectorAll('mark')].map((mark) => mark.textContent),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  search.mockReset().mockReturnValue([])
  Element.prototype.scrollIntoView = () => {}
})
afterEach(() => vi.useRealTimers())

it('starts with recent notes', async () => {
  const finder = open(['A.md', 'B.md', 'C.md'], ['C.md', 'A.md'])
  expect(finder.results()).toEqual(['C', 'A'])
  finder.press('Enter')
  expect(finder.onOpen).toHaveBeenCalledWith('C.md')
})

it('has one row for Enter, which the mouse moves as well', async () => {
  const finder = open(['A.md', 'B.md', 'C.md'])
  const rows = () => [...document.querySelectorAll('[role=option]')]
  const marked = () => rows().flatMap((row, i) => (row.ariaSelected === 'true' ? [i] : []))
  finder.press('ArrowDown')
  act(() => void rows()[2].dispatchEvent(new PointerEvent('pointermove', { bubbles: true })))
  expect(marked()).toEqual([2])
  finder.press('ArrowUp')
  expect(marked()).toEqual([1])
  finder.press('Enter')
  expect(finder.onOpen).toHaveBeenCalledWith('B.md')
})

it('finds names with all words in any order', async () => {
  const finder = open(['Lemon cake.md', 'The risotto lemon.md', 'Lemon risotto.md', 'Risotto.md'])
  await finder.type('risotto lemon')
  expect(finder.results()).toEqual(['The risotto lemon', 'Lemon risotto'])
  expect(finder.marked()).toEqual(['risotto', 'lemon', 'Lemon', 'risotto'])
})

it('puts names with typos behind the texts that have the words, but not behind texts with typos', async () => {
  const finder = open(['Rides.md', 'The ridge.md', 'Alps.md', 'Ridge.md'])
  const alps = { id: 'Alps.md', path: 'Alps.md', from: 0 }
  search.mockReturnValue([{ ...alps, excerpt: 'Up to the ridge' }])
  await finder.type('ridge')
  expect(finder.results()).toEqual(['Ridge', 'The ridge', 'Alps', 'Rides'])
  search.mockReturnValue([{ ...alps, excerpt: 'Up to the bridges' }])
  await finder.type('ridges')
  expect(finder.results()).toEqual(['Alps', 'Rides', 'Ridge', 'The ridge'])
  search.mockReturnValue([{ ...alps, excerpt: 'Up to the ridge' }])
  await finder.type('ridgee')
  expect(finder.results()).toEqual(['Ridge', 'The ridge', 'Rides', 'Alps'])
})

it('opens the first result once it is there', async () => {
  const finder = open(['Risotto.md', 'Dinner.md'])
  await finder.type('rissoto', 50)
  expect(finder.results()).toEqual([])
  finder.press('Enter')
  await act(() => vi.advanceTimersByTimeAsync(200))
  expect(finder.onOpen).toHaveBeenCalledWith('Risotto.md')
})

it('marks every word in a text', async () => {
  const finder = open(['Dinner.md'])
  search.mockReturnValue([
    { id: 'Dinner.md', path: 'Dinner.md', from: 0, excerpt: 'Add lemon to **risotto** and lemons' },
  ])
  await finder.type('risotto to lemon')
  expect(finder.marked()).toEqual(['lemon', 'to', 'risotto', 'lemon'])
})

it('offers to create a note when nothing matches', async () => {
  const finder = open(['Dinner.md'])
  await finder.type('Paella ')
  expect(finder.results()).toEqual(['Create “Paella”'])
  finder.press('Enter')
  expect(finder.close).toHaveBeenCalled()
  expect(finder.onCreate).toHaveBeenCalledWith('Paella')
})

it('creates nothing before the search is done or with a name that is not allowed', async () => {
  const finder = open(['Dinner.md'])
  await finder.type('Paella', 100)
  finder.press('Enter')
  await finder.type('Paella', 200)
  expect(finder.onCreate).not.toHaveBeenCalled()
  await finder.type('Paella: the best/worst')
  expect(finder.results()).toEqual([])
})
