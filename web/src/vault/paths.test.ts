import { expect, it } from 'vitest'
import { decodeFragment, resolve } from './links'
import { availableName, entryAt, folderFor, missingNotePath, placed } from './paths'
import type { Entry } from '../api'

const source = 'Notes/Week/Today.md'
const note = (path: string): Entry => ({ path, id: path, kind: 'note', hash: '', revision: 1, size: 0 })

it.each([
  ['./Plan#intro', true, 'Notes/Week/Plan.md'],
  ['../A%20B?query#heading', true, 'Notes/A B.md'],
  ['Shared/Map', true, 'Shared/Map.md'],
  ['Shared/Map', false, 'Notes/Week/Shared/Map.md'],
  ['/Shared/Map', false, 'Shared/Map.md'],
  ['Plan', true, 'Notes/Week/Plan.md'],
  ['Plan.MD', false, 'Notes/Week/Plan.MD'],
])('creates %s at the same location used for lookup (wiki %s)', (target, wiki, path) => {
  expect(missingNotePath(target, wiki, source)).toBe(path)
  expect(resolve(target, wiki, source, [note(path)])).toEqual([note(path)])
})

it('still prefers the root over siblings for bare wiki names', () => {
  const root = note('Plan.md')
  expect(resolve('Plan', true, source, [note('Notes/Week/Plan.md'), root])).toEqual([root])
})

it.each(['../../../Oops', 'Bad%2fThing', 'Bad%5CThing', 'Oops%', '#heading', '//example.org', '../'])(
  'does not offer to create an invalid or fragment-only link %s',
  (target) => expect(missingNotePath(target, true, source)).toBeUndefined(),
)

it('reads a heading with a stray percent sign as written', () => {
  expect(decodeFragment('caf%C3%A9')).toBe('café')
  expect(decodeFragment('100%')).toBe('100%')
})

it('finds and avoids names whose accents have another form', () => {
  const [one, two] = ['\u00dcbung.md', 'U\u0308bung.md']
  const at = (path: string, ...paths: string[]) => entryAt(paths.map(note), path)?.path
  expect(at(one, two)).toBe(two)
  expect(at(two, 'A.md', one)).toBe(one)
  expect(at(one, two, one)).toBe(one)
  expect(at('\u1ec7.md', 'e\u0302\u0323.md', 'e\u0323\u0302.md')).toBeUndefined()
  expect(at('\u00fcbung.md', two)).toBeUndefined()
  expect(entryAt([{ ...note(two), deleted: true }], one)).toBeUndefined()

  expect(availableName([note(two)], '', one)).toBe('\u00dcbung (2).md')
  expect(availableName([note(two), note('U\u0308bung (2).md')], '', one)).toBe('\u00dcbung (3).md')
  expect(availableName([note(two)], 'Trips', one)).toBe('Trips/' + one)
})

it('puts a new file into the folder that is there', () => {
  const [one, two] = ['\u00dcbungen', 'U\u0308bungen']
  const folders = ['Trips', 'Trips/' + two].map((path): Entry => ({ ...note(path), kind: 'folder' }))
  expect(placed(folders, `Trips/${one}/Mai/${one}.md`)).toBe(`Trips/${two}/Mai/${one}.md`)
  expect(placed(folders, `Trips/${two}/A.md`)).toBe(`Trips/${two}/A.md`)
  expect(placed(folders, one + '/A.md')).toBe(one + '/A.md')
  expect(placed(folders, 'A.md')).toBe('A.md')
})

it.each([
  ['Rome.md', '', 'Trips'],
  ['Rome.MD', 'Files', 'Trips'],
  ['map.png', '', 'Trips/assets'],
  ['map.png', 'Files', 'Files'],
  ['readme.md.zip', '', 'Trips/assets'],
])('puts %s beside a note or to its attachments (folder for all: "%s")', (file, all, folder) => {
  expect(folderFor(file, all, 'Trips/Porto.md')).toBe(folder)
})

it('puts files that are added without a folder at the top', () => {
  expect(folderFor('Rome.md', '', 'Porto.md')).toBe('')
  expect(folderFor('map.png', '', 'Porto.md')).toBe('assets')
})
