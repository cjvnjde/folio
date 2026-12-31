import { expect, it } from 'vitest'
import type { Entry } from '../api'
import { organize, visibleRows } from './tree'
import { arrowTarget, findTitle } from './treeKeys'

const entry = (path: string, kind: Entry['kind'] = 'note'): Entry => ({
  id: path,
  path,
  kind,
  hash: '',
  revision: 1,
  size: 0,
})
const tree = organize(
  [
    entry('Plans', 'folder'),
    entry('Plans/Empty', 'folder'),
    entry('Plans/🚀 Launch.md'),
    entry('Alpha.md'),
    entry('Beta.md'),
  ],
  '',
)
const expanded = new Set(['Plans', 'Plans/Empty'])
const rows = visibleRows(tree, expanded)
const at = (path: string) => rows.findIndex((row) => row.entry.path === path)

it('lists what is in the open folders with its place among its siblings', () => {
  expect(rows.map((row) => [row.entry.path, row.level, `${row.position}/${row.count}`])).toEqual([
    ['Plans', 1, '1/3'],
    ['Plans/Empty', 2, '1/2'],
    ['Plans/🚀 Launch.md', 2, '2/2'],
    ['Alpha.md', 1, '2/3'],
    ['Beta.md', 1, '3/3'],
  ])
  expect(visibleRows(tree, new Set()).map((row) => row.entry.path)).toEqual(['Plans', 'Alpha.md', 'Beta.md'])
})

it('goes into and out of folders with the arrow keys', () => {
  const press = (key: string, path: string, open = expanded) => arrowTarget(key, rows, at(path), open)
  expect(press('ArrowRight', 'Plans')).toBe(at('Plans/Empty'))
  expect(press('ArrowRight', 'Plans', new Set())).toBe('toggle')
  expect(press('ArrowRight', 'Plans/Empty')).toBe(at('Plans/Empty'))
  expect(press('ArrowRight', 'Alpha.md')).toBe(at('Alpha.md'))
  expect(press('ArrowLeft', 'Plans')).toBe('toggle')
  expect(press('ArrowLeft', 'Plans/🚀 Launch.md')).toBe(at('Plans'))
  expect(press('End', 'Plans')).toBe(4)
  expect(press('x', 'Plans')).toBeUndefined()
})

it('finds the next title that starts with what was typed', () => {
  expect(findTitle(rows, at('Beta.md'), 'L')).toBe(at('Plans/🚀 Launch.md'))
  expect(findTitle(rows, at('Alpha.md'), 'al')).toBe(at('Alpha.md'))
  expect(findTitle(rows, at('Alpha.md'), 'zzz')).toBe(at('Alpha.md'))
})

it('finds a title from a Mac, which can have its accents apart from the letters', () => {
  const rows = visibleRows(organize([entry('Alpha.md'), entry('U\u0308bung.md')], ''), new Set())
  expect(findTitle(rows, 0, '\u00fc')).toBe(1)
  expect(findTitle(rows, 0, '\u00dcb')).toBe(1)
})

it('goes to the next title with one letter, and stays while more letters still fit', () => {
  const rows = visibleRows(
    organize([entry('Meals.md'), entry('Meeting.md'), entry('Mentor.md')], ''),
    new Set(),
  )
  expect(findTitle(rows, 0, 'm')).toBe(1)
  expect(findTitle(rows, 1, 'me')).toBe(1)
  expect(findTitle(rows, 1, 'men')).toBe(2)
  expect(findTitle(rows, 2, 'mea')).toBe(0)
})
