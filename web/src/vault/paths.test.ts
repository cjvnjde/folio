import { expect, it } from 'vitest'
import { decodeFragment, resolve } from './links'
import { missingNotePath } from './paths'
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
