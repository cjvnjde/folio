import { describe, expect, it } from 'vitest'
import type { Entry } from '../api'
import { explainTarget, readTarget, targets, writeTarget } from './target'

const entry = (path: string, fields: Partial<Entry> = {}): Entry => ({
  id: path,
  path,
  kind: path.endsWith('.md') ? 'note' : 'folder',
  revision: 1,
  size: 0,
  hash: '',
  ...fields,
})
const entries = [
  entry('Today.md'),
  entry('Journal'),
  entry('Trips'),
  entry('Trips.md'),
  entry('Old', { deleted: true }),
  entry('Prompts'),
  entry('Prompts/Open.md'),
  entry('photo.png', { kind: 'asset' }),
]

describe('the note or folder of a task', () => {
  it.each([
    ['Today', 'Today.md'],
    [' /Today.md ', 'Today.md'],
    ['Journal', 'Journal'],
    ['Journal/', 'Journal'],
    ['Trips', 'Trips.md'],
    ['Trips/', 'Trips'],
    ['New note', 'New note.md'],
    ['New folder/', 'New folder'],
    ['Old', 'Old.md'],
    ['', ''],
    ['/', ''],
  ])('reads %s as %s', (typed, path) => {
    expect(readTarget(typed, entries)).toBe(path)
    expect(readTarget(writeTarget(path), entries)).toBe(path)
  })

  it('suggests everything but prompts, files and the trash', () => {
    expect(targets(entries)).toEqual(['Journal/', 'Today', 'Trips', 'Trips/'])
  })

  it('tells what can change', () => {
    expect(explainTarget('Today.md', entries)).toContain('nothing else')
    expect(explainTarget('New.md', entries)).toContain('first run makes')
    expect(explainTarget('Journal', entries)).toContain('add notes')
    expect(explainTarget('Prompts/Open.md', entries)).toContain('can’t write')
    expect(explainTarget('Prompts', entries)).toContain('can’t write')
  })
})
