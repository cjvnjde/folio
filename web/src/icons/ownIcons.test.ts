import { expect, it } from 'vitest'
import type { Entry } from '../api'
import { iconPath, ownIconFolder } from '../vault/paths'
import { iconName, keptElsewhere, ownIcons, searchOwnIcons } from './ownIcons'

const file = (id: string, path: string, hash: string, day: number): Entry => ({
  id,
  path,
  hash,
  kind: 'asset',
  revision: 1,
  size: 1,
  editedAt: `2026-12-0${day}T10:00:00Z`,
})
const note = (id: string, path: string, deleted?: boolean): Entry => ({
  ...file(id, path, id, 1),
  kind: 'note',
  deleted,
})
const kept = (name: string) => `${ownIconFolder}/${name}.png`

it('has each picture once, and the last one first', () => {
  const entries = [
    note('porto', 'Trips/🏖️ Porto.md'),
    note('rome', 'Trips/Rome.md'),
    note('oslo', 'Trips/Oslo.md'),
    note('gone', 'Gone.md', true),
    file('1', kept('A rocket'), 'rocket', 1),
    file('2', iconPath('porto'), 'rocket', 9),
    file('3', iconPath('rome'), 'cup', 3),
    file('4', iconPath('oslo'), 'cup', 2),
    file('5', iconPath('gone'), 'tree', 5),
    // The server has not seen these two yet. One is a copy.
    file('6', kept('A cat'), '', 6),
    note('bonn', 'Trips/Bonn.md'),
    file('7', iconPath('bonn'), '', 7),
    file('8', 'assets/photo.png', 'photo', 8),
  ]
  const icons = ownIcons(entries)
  expect(icons.map(({ name, entry, notes }) => [name, entry.id, notes])).toEqual([
    ['A cat', '6', []],
    ['Oslo', '4', ['Rome', 'Oslo']],
    // Another note with it leaves it in its place.
    ['A rocket', '1', ['Porto']],
  ])
  expect(icons.map(({ kept }) => kept.length)).toEqual([1, 0, 1])
  expect(searchOwnIcons('ROCK a', icons).map(({ name }) => name)).toEqual(['A rocket'])

  expect(keptElsewhere(entries, entries[5])).toBe(true)
  expect(keptElsewhere(entries, entries[8])).toBe(false)
})

it('names a file by a description', () => {
  expect(iconName(' ..a paper/plane:\n 50% off? ')).toBe('a paper plane 50 off')
  expect(iconName('🚀'.repeat(90))).toBe('🚀'.repeat(60))
  expect(iconName('///')).toBe('icon')
})
