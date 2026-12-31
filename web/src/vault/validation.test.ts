import { expect, it } from 'vitest'
import type { Entry } from '../api'
import { nameProblems, validatePath } from './validation'

const entry = (path: string, kind: Entry['kind'] = 'folder'): Entry => ({
  id: path,
  path,
  kind,
  revision: 1,
  size: 1,
  hash: '',
})
const refused = nameProblems.blank

it('refuses a name that the server can’t read: half of a character', () => {
  expect(() => validatePath([], 'Prompts/Plan 👍.md', 'note')).not.toThrow()
  expect(() => validatePath([], 'Prompts/Plan \ud83d.md', 'note')).toThrow(nameProblems.characters)
})

it.each([
  ['Rome: a trip.md', 'colon'],
  ['a\\b.md', 'colon'],
  ['a\tb.md', 'characters'],
  ['a%2Fb.md', 'characters'],
  ['.hidden.md', 'dot'],
  ['%2e.md', 'dot'],
  ['Trips//a.md', 'empty'],
  [`${'ü'.repeat(127)}.md`, 'long'],
] as const)('says what is wrong with the name %j', (path, problem) => {
  expect(() => validatePath([], path, 'note')).toThrow(nameProblems[problem])
})

it('gives nobody a name with a blank at its start or end, but works with one that is there', () => {
  // Made outside Folio, where the server takes such names.
  const entries = [entry('Notes '), entry('Notes / draft.md', 'note'), entry('Other')]
  expect(() => validatePath(entries, 'Plans /A.md', 'note')).toThrow(refused)
  expect(() => validatePath(entries, 'Other/ A.md', 'note')).toThrow(refused)
  expect(() => validatePath(entries, 'Other/A .md', 'note')).toThrow(refused)
  expect(() => validatePath(entries, 'Notes /A.md', 'note')).not.toThrow()
  expect(() => validatePath(entries, 'Notes /Sub/A.md', 'note')).not.toThrow()
  // The file keeps its name when it only moves.
  expect(() => validatePath(entries, 'Other/ draft.md', 'note', 'Notes / draft.md')).not.toThrow()
  expect(() => validatePath(entries, 'Other/ draft.md', 'note', 'Other')).toThrow(refused)
})

it('refuses a name that looks the same as another', () => {
  const [one, two] = ['Trips/\u00dcbung.md', 'Trips/U\u0308bung.md']
  for (const [there, path] of [
    [one, one],
    [one, two],
    [two, one],
  ]) {
    const entries = [entry('Trips'), entry(there, 'note')]
    expect(() => validatePath(entries, path, 'note')).toThrow('already taken')
    // Its own name can change its form.
    expect(() => validatePath(entries, path, 'note', there)).not.toThrow()
    expect(() => validatePath([{ ...entry(there, 'note'), deleted: true }], path, 'note')).not.toThrow()
  }
})
