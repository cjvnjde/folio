import { expect, it } from 'vitest'
import type { Entry } from '../api'
import { moveError, organize, outermost, pathError, presentation, rowPath, visibleRows } from './tree'

function entry(path: string, kind: Entry['kind'] = 'folder'): Entry {
  return { id: path, path, kind, hash: '', revision: 1, size: 0 }
}

it('hides per-note attachment storage without hiding ordinary folders or freeing their paths', () => {
  const tree = organize(
    [
      entry('Notes'),
      entry('Notes/assets'),
      entry('Notes/assets/photo.png', 'asset'),
      { ...entry('Notes/assets/Old.md', 'note'), deleted: true },
      entry('assets'),
      entry('Diagrams'),
      entry('Diagrams/chart.svg', 'asset'),
    ],
    '',
  )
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

it('keeps icon storage hidden after removal without hiding notes in its parents', () => {
  const folders = [entry('assets'), entry('assets/page-icons')]
  const icon = entry('assets/page-icons/page-id.png', 'asset')
  expect(organize([...folders, icon], 'Media').children.has('')).toBe(false)
  const note = entry('assets/Design.md', 'note')
  const tree = organize([...folders, { ...icon, deleted: true }, note], 'Media')
  expect(tree.children.get('')).toEqual([folders[0]])
  expect(tree.children.get('assets')).toEqual([note])
  expect(tree.paths.has('assets/page-icons/page-id.png')).toBe(false)
})

it('sorts notes by their last edit and keeps folders by name', () => {
  const note = (path: string, day: number) => ({
    ...entry(path, 'note'),
    editedAt: `2026-01-0${day}T00:00:00Z`,
  })
  const entries = [note('A.md', 1), note('C.md', 3), entry('Z'), entry('B.md', 'note'), entry('Y')]
  const paths = (sort?: 'edited') =>
    organize(entries, '', sort)
      .children.get('')!
      .map(({ path }) => path)
  expect(paths()).toEqual(['Y', 'Z', 'A.md', 'B.md', 'C.md'])
  expect(paths('edited')).toEqual(['Y', 'Z', 'C.md', 'A.md', 'B.md'])
})

it('puts what was deleted last at the top of the trash', () => {
  const gone = (path: string, deletedAt?: string) => ({ ...entry(path, 'note'), deleted: true, deletedAt })
  const entries = [gone('Old.md'), gone('B.md', '2026-01-02T00:00:00Z'), gone('A.md', '2026-01-02T00:00:00Z')]
  const { trash } = organize([...entries, gone('New.md', '2026-01-03T00:00:00Z')], '')
  expect(trash.map(({ path }) => path)).toEqual(['New.md', 'A.md', 'B.md', 'Old.md'])
})

it('keeps a trashed attachment restorable without showing it in the live file tree', () => {
  const image = { ...entry('assets/photo.png', 'asset'), deleted: true }
  const tree = organize([image], '')
  expect(tree.trash).toEqual([image])
  expect(tree.paths.has(image.path)).toBe(false)
  expect(tree.byId.has(image.id)).toBe(false)
})

it('separates complete emoji sequences from titles but keeps ordinary leading numbers', () => {
  for (const icon of ['1\uFE0F\u20E3', '\u{1F1E8}\u{1F1E6}', '\u{1F469}\u{1F3FF}\u200D\u{1F4BB}']) {
    expect(presentation(entry(`Folder/${icon} Plan.md`, 'note'))).toMatchObject({ icon, title: 'Plan' })
  }
  expect(presentation(entry('1 Plan.md', 'note'))).toMatchObject({ icon: '', title: '1 Plan' })
})

it('skips selected entries whose folder is selected too', () => {
  const picked = [
    entry('A'),
    entry('A/one.md', 'note'),
    entry('A/B/two.md', 'note'),
    entry('AB/three.md', 'note'),
    entry('C.md', 'note'),
  ]
  expect(outermost(picked).map((entry) => entry.path)).toEqual(['A', 'AB/three.md', 'C.md'])
})

it('has no row for a project note in a folder, which stands for it', () => {
  const paths = ['Project.md', 'Thesis/🎓 Project.md', 'Thesis/Draft.md', 'Trips/Plan.md']
  const tree = organize([entry('Thesis'), entry('Trips'), ...paths.map((path) => entry(path, 'note'))], '')
  const rows = visibleRows(tree, new Set(tree.folders.map(({ id }) => id)))
  expect(rows.map((row) => [row.entry.path, row.position, row.count])).toEqual([
    ['Thesis', 1, 3],
    ['Thesis/Draft.md', 1, 1],
    ['Trips', 2, 3],
    ['Trips/Plan.md', 1, 1],
    ['Project.md', 3, 3],
  ])
  expect(rowPath(tree, 'Thesis/🎓 Project.md')).toBe('Thesis')
  for (const path of ['Project.md', 'Thesis', 'Thesis/Draft.md']) expect(rowPath(tree, path)).toBe(path)
})

it('shows every note of a folder with two project notes, except the one that gives its icon', () => {
  const [folder, ...notes] = [entry('A'), entry('A/Project.md', 'note'), entry('A/🎓 Project.md', 'note')]
  const tree = organize([folder, ...notes], '')
  const shown = visibleRows(tree, new Set([folder.id])).map((row) => row.entry)
  expect(shown).toHaveLength(2)
  expect(shown).not.toContain(tree.projects.get('A'))
})

it('moves no two files with one name to the same folder', () => {
  const files = ['Trips', 'A/Plan.md', 'B/Plan.md', 'Trips/Rome.md'].map((path) =>
    entry(path, path.endsWith('.md') ? 'note' : 'folder'),
  )
  const [, one, two, there] = files
  const tree = organize(files, '')
  expect(moveError(tree, 'Trips', [one, there])).toBeUndefined()
  expect(moveError(tree, 'Trips', [one, two])).toMatch(/taken/)
})

it('takes a name in another form of its accents for the same one', () => {
  const [one, two] = ['\u00dcbung.md', 'U\u0308bung.md']
  const there = entry('Trips/' + two, 'note')
  const tree = organize([entry('Trips'), there], '')
  expect(pathError(tree, 'Trips', one)).toMatch(/taken/)
  expect(pathError(tree, '', one)).toBeUndefined()
  // Its own name.
  expect(pathError(tree, 'Trips', one, there)).toBeUndefined()
})

it('shows a project folder with the icon of its project note', () => {
  const [folder, plain, own] = [entry('Thesis'), entry('Trips'), entry('Thesis/🎓 Project.md', 'note')]
  const { projects } = organize(
    [folder, plain, own, { ...entry('Trips/Project.md', 'note'), deleted: true }],
    '',
  )
  expect([...projects]).toEqual([['Thesis', own]])
  expect(presentation(folder, true, projects.get('Thesis'))).toMatchObject({ icon: '🎓', title: 'Thesis' })
  const { icon, Glyph } = presentation(folder, true, entry('Thesis/Project.md', 'note'))
  expect(icon).toBe('')
  expect(Glyph).not.toBe(presentation(plain, true).Glyph)
})
