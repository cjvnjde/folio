import { expect, it } from 'vitest'
import type { Entry } from '../api'
import { matchFiles } from './fileSearch'

const files = [
  'Packing/Old tent.md',
  'Trips/packed bags.jpg',
  'Trips/Repacking.md',
  'Trips/What to pack.md',
  'Trips/🎒 Packing list.md',
  'Alps.md',
].map((path): Entry => ({
  id: path,
  path,
  kind: path.endsWith('.md') ? 'note' : 'asset',
  hash: '',
  size: 0,
  revision: 1,
}))
const names = (typed: string) => matchFiles(files, typed).map(({ path }) => path)

it('puts names that start with the text first, and notes before files', () => {
  expect(names('pack')).toEqual([
    'Trips/🎒 Packing list.md',
    'Trips/packed bags.jpg',
    'Trips/What to pack.md',
    'Trips/Repacking.md',
    'Packing/Old tent.md',
  ])
  expect(names('Packing list')).toEqual(['Trips/🎒 Packing list.md'])
})

it('finds words in any order, also those of the folder', () => {
  expect(names('list trips')).toEqual(['Trips/🎒 Packing list.md'])
  expect(names('trips/re')).toEqual(['Trips/Repacking.md'])
  expect(names('pcking')).toEqual([])
})

it('has every file before something is typed', () => {
  expect(names('')).toHaveLength(files.length)
  expect(names('').at(-1)).toBe('Trips/packed bags.jpg')
})

it('finds an accent in either form', () => {
  const [one, two] = ['\u00dcbung', 'U\u0308bung']
  for (const [saved, typed] of [
    [one, two],
    [two, one],
  ]) {
    const file: Entry = { ...files[0], id: saved, path: `Trips/${saved}.md` }
    expect(matchFiles([...files, file], typed.toLowerCase())).toEqual([file])
  }
})
