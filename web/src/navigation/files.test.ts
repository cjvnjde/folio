import { expect, it } from 'vitest'
import type { Entry } from '../types'
import { organize, pathError } from './files'

function entry(path: string, kind: Entry['kind'] = 'folder'): Entry {
  return { id: path, path, kind, hash: '', revision: 1, size: 0 }
}

it('hides per-note attachment storage without hiding ordinary folders or freeing their paths', () => {
  const tree = organize([
    entry('Notes'),
    entry('Notes/assets'),
    entry('Notes/assets/photo.png', 'asset'),
    { ...entry('Notes/assets/Old.md', 'note'), deleted: true },
    entry('assets'),
    entry('Diagrams'),
    entry('Diagrams/chart.svg', 'asset'),
  ], '')
  expect(tree.children.get('')).toEqual([entry('assets'), entry('Diagrams'), entry('Notes')])
  expect(tree.children.has('Notes')).toBe(false)
  expect(tree.trash.map((item) => item.path)).toEqual(['Notes/assets/Old.md'])
  expect(pathError(tree, 'Notes', 'assets')).toMatch(/taken/)
})

it('keeps the path to real notes inside configured storage but omits attachment-only branches', () => {
  const entries = [
    entry('Library'),
    entry('Library/media'),
    entry('Library/media/photos'),
    entry('Library/media/photos/day.jpg', 'asset'),
  ]
  expect(organize(entries, 'Library/media').children.has('')).toBe(false)
  const note = entry('Library/media/Index.md', 'note')
  const tree = organize([note, ...entries], 'Library/media')
  expect(tree.children.get('')).toEqual([entry('Library')])
  expect(tree.children.get('Library')).toEqual([entry('Library/media')])
  expect(tree.children.get('Library/media')).toEqual([note])
})
