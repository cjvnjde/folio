import { describe, expect, it } from 'vitest'
import type { Entry } from '../api'
import type { HiddenChoices } from '../vault/hidden'
import {
  ancestorsOf,
  hasRow,
  hidingOf,
  inFolder,
  moveError,
  nearestVisibleFolder,
  organize,
  outermost,
  pathError,
  presentation,
  rowPath,
  rowsIn,
  staysIfHidden,
  visibleRows,
  withinFolder,
  withActive,
  type Tree,
} from './tree'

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
  expect(rowsIn(tree, '')).toEqual([entry('assets'), entry('Diagrams'), entry('Notes')])
  expect(rowsIn(tree, 'Notes')).toEqual([])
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
  expect(rowsIn(organize(entries, 'Library/media'), '')).toEqual([])
  const note = entry('Library/media/Index.md', 'note')
  const tree = organize([note, ...entries], 'Library/media')
  expect(rowsIn(tree, '')).toEqual([entry('Library')])
  expect(rowsIn(tree, 'Library')).toEqual([entry('Library/media')])
  expect(rowsIn(tree, 'Library/media')).toEqual([note])
})

it('keeps icon storage hidden after removal without hiding notes in its parents', () => {
  const folders = [entry('assets'), entry('assets/page-icons')]
  const icon = entry('assets/page-icons/page-id.png', 'asset')
  // There is no way to show it: moving an icon would take it from its page.
  expect(organize([...folders, icon], 'Media', { showsHidden: true }).children.has('')).toBe(false)
  const note = entry('assets/Design.md', 'note')
  const tree = organize([...folders, { ...icon, deleted: true }, note], 'Media', { showsHidden: true })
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
    organize(entries, '', { sort })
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

describe('hidden files and folders', () => {
  const files = [
    entry('Archive'),
    entry('Archive/2024'),
    entry('Archive/2024/Tax.md', 'note'),
    entry('Trips'),
    entry('Trips/Project.md', 'note'),
    entry('Trips/Rome.md', 'note'),
    entry('Trips/assets'),
    entry('Trips/assets/map.png', 'asset'),
  ]
  const all = new Set(files.map(({ id }) => id))
  const see = (choices: HiddenChoices, showsHidden = false) => organize(files, '', { choices, showsHidden })
  const paths = (tree: Tree) => visibleRows(tree, all).map(({ entry }) => entry.path)

  it('has no rows for them until they are asked for', () => {
    const choices = new Map([['Archive', true]])
    expect(paths(see(choices))).toEqual(['Trips', 'Trips/Rome.md'])
    const tree = see(choices, true)
    expect(paths(tree)).toEqual([
      'Archive',
      'Archive/2024',
      'Archive/2024/Tax.md',
      'Trips',
      'Trips/assets',
      'Trips/assets/map.png',
      'Trips/Project.md',
      'Trips/Rome.md',
    ])
    const why = [...tree.hidden].map(([id, { by, owner }]) => [id, by.path, owner])
    expect(why).toEqual([
      ['Archive', 'Archive', true],
      ['Archive/2024', 'Archive', true],
      ['Archive/2024/Tax.md', 'Archive', true],
      ['Trips/Project.md', 'Trips/Project.md', false],
      ['Trips/assets', 'Trips/assets', false],
      ['Trips/assets/map.png', 'Trips/assets', false],
    ])
  })

  it('shows what Folio hides by itself when the owner says so', () => {
    const tree = see(
      new Map([
        ['Trips/assets', false],
        ['Trips/Project.md', false],
      ]),
    )
    expect(paths(tree)).toContain('Trips/assets/map.png')
    expect(rowPath(tree, 'Trips/Project.md')).toBe('Trips/Project.md')
    // It is still the note of the project.
    expect(tree.projects.get('Trips')?.path).toBe('Trips/Project.md')
    expect(tree.folders.map(({ path }) => path)).toContain('Trips/assets')
  })

  it('offers folders that the owner hid after the others, and never those of attachments', () => {
    const { folders } = see(new Map([['Archive', true]]))
    expect(folders.map(({ path }) => path)).toEqual(['Trips', 'Archive', 'Archive/2024'])
  })

  it('leads to the closest folder that has a row', () => {
    const tree = see(new Map([['Archive/2024', true]]))
    expect(rowPath(tree, 'Archive/2024/Tax.md')).toBe('Archive')
    expect(rowPath(see(new Map([['Archive', true]])), 'Archive/2024/Tax.md')).toBe('')
  })

  it('keeps a choice only where it differs from what Folio does', () => {
    const [note, own] = [files[5], files[6]]
    const tree = see(new Map())
    expect(hidingOf(tree, [note, own], true)).toEqual([
      [note.id, true],
      [own.id, undefined],
    ])
    expect(hidingOf(tree, [note, own], false)).toEqual([
      [note.id, undefined],
      [own.id, false],
    ])
  })

  it('hides root Skills and Automations folders by default, but leaves nested ones visible', () => {
    const extra = [
      ...files,
      entry('Skills', 'folder'),
      entry('Skills/Review.md', 'note'),
      entry('Automations', 'folder'),
      entry('Automations/Daily.md', 'note'),
      entry('Trips/Skills', 'folder'),
      entry('Trips/Skills/Packing.md', 'note'),
    ]
    const hiddenTree = organize(extra, '')
    expect(
      hasRow(
        hiddenTree,
        extra.find((e) => e.path === 'Skills')!,
      ),
    ).toBe(false)
    expect(
      hasRow(
        hiddenTree,
        extra.find((e) => e.path === 'Skills/Review.md')!,
      ),
    ).toBe(false)
    expect(
      hasRow(
        hiddenTree,
        extra.find((e) => e.path === 'Automations')!,
      ),
    ).toBe(false)
    expect(
      hasRow(
        hiddenTree,
        extra.find((e) => e.path === 'Automations/Daily.md')!,
      ),
    ).toBe(false)
    expect(
      hasRow(
        hiddenTree,
        extra.find((e) => e.path === 'Trips/Skills')!,
      ),
    ).toBe(true)
    expect(hiddenTree.folders.map(({ path }) => path)).not.toContain('Skills')
    expect(hiddenTree.folders.map(({ path }) => path)).not.toContain('Automations')

    const shownTree = organize(extra, '', { showsHidden: true })
    expect(
      hasRow(
        shownTree,
        extra.find((e) => e.path === 'Skills')!,
      ),
    ).toBe(true)
    expect(
      hasRow(
        shownTree,
        extra.find((e) => e.path === 'Automations')!,
      ),
    ).toBe(true)
  })

  it('temporarily shows only the open hidden note and its hidden folders without revealing siblings', () => {
    const extra = [
      ...files,
      entry('Archive/2023'),
      entry('Archive/2023/Old.md', 'note'),
      entry('Archive/2024/Receipts.md', 'note'),
      entry('Archive/Project.md', 'note'),
      entry('Trips/Hidden.md', 'note'),
      entry('Trips/OtherHidden.md', 'note'),
      entry('Skills'),
      entry('Skills/Review.md', 'note'),
      entry('Skills/Minutes.md', 'note'),
    ]
    const choices = new Map([
      ['Archive', true],
      ['Trips/Hidden.md', true],
      ['Trips/OtherHidden.md', true],
    ])
    const base = organize(extra, '', { choices })
    const allIds = new Set(extra.map(({ id }) => id))
    const shownPaths = (active: string) =>
      visibleRows(withActive(base, active), allIds).map(({ entry }) => entry.path)

    // Visible note keeps the exact same Tree instance and shows nothing hidden.
    expect(withActive(base, 'Trips/Rome.md')).toBe(base)
    expect(shownPaths('Trips/Rome.md')).toEqual(['Trips', 'Trips/Rome.md'])

    // Hidden note in a visible folder shows only that note, not hidden siblings.
    expect(shownPaths('Trips/Hidden.md')).toEqual(['Trips', 'Trips/Hidden.md', 'Trips/Rome.md'])
    expect(rowPath(withActive(base, 'Trips/Hidden.md'), 'Trips/Hidden.md')).toBe('Trips/Hidden.md')

    // Note inside a hidden folder shows only its ancestor path, not sibling folders or sibling notes.
    expect(shownPaths('Archive/2024/Tax.md')).toEqual([
      'Archive',
      'Archive/2024',
      'Archive/2024/Tax.md',
      'Trips',
      'Trips/Rome.md',
    ])
    expect(rowPath(withActive(base, 'Archive/2024/Tax.md'), 'Archive/2024/Tax.md')).toBe(
      'Archive/2024/Tax.md',
    )

    // Folio-hidden Skills note shows only Skills and that skill.
    expect(shownPaths('Skills/Review.md')).toEqual(['Skills', 'Skills/Review.md', 'Trips', 'Trips/Rome.md'])

    // A project note in a visible folder stays represented by its folder; in a hidden folder, that folder appears.
    expect(withActive(base, 'Trips/Project.md')).toBe(base)
    expect(shownPaths('Archive/Project.md')).toEqual(['Archive', 'Trips', 'Trips/Rome.md'])
    expect(rowPath(withActive(base, 'Archive/Project.md'), 'Archive/Project.md')).toBe('Archive')

    // Hidden attachments are not revealed in the tree.
    expect(withActive(base, 'Trips/assets/map.png')).toBe(base)

    // staysIfHidden matches the open note and its ancestor folders (or the folder for a project note).
    const find = (path: string) => extra.find((e) => e.path === path)!
    expect(staysIfHidden(base, 'Archive/2024/Tax.md', find('Archive'))).toBe(true)
    expect(staysIfHidden(base, 'Archive/2024/Tax.md', find('Archive/2024'))).toBe(true)
    expect(staysIfHidden(base, 'Archive/2024/Tax.md', find('Archive/2024/Tax.md'))).toBe(true)
    expect(staysIfHidden(base, 'Archive/2024/Tax.md', find('Archive/2023'))).toBe(false)
    expect(staysIfHidden(base, 'Trips/Project.md', find('Trips'))).toBe(true)
    expect(staysIfHidden(base, 'Trips/Project.md', find('Trips/Rome.md'))).toBe(false)
  })
})

describe('folder focus helpers', () => {
  const deep = [
    entry('Eng', 'folder'),
    entry('Eng/Platform', 'folder'),
    entry('Eng/Platform/Search', 'folder'),
    entry('Eng/Platform/Search/Rank.md', 'note'),
    entry('Engineering', 'folder'),
    entry('Engineering/Other.md', 'note'),
  ]

  it('matches paths inside a folder without confusing shared prefixes', () => {
    expect(inFolder('Eng/Platform/Search', 'Eng')).toBe(true)
    expect(inFolder('Eng', 'Eng')).toBe(false)
    expect(withinFolder('Eng', 'Eng')).toBe(true)
    expect(inFolder('Engineering/Other.md', 'Eng')).toBe(false)
    expect(withinFolder('Engineering/Other.md', 'Eng')).toBe(false)
    expect(inFolder('Any.md', '')).toBe(true)
  })

  it('scopes visibleRows to a focused root starting at level 1 and resolves ancestors', () => {
    const tree = organize(deep, '')
    const expanded = new Set(deep.map(({ id }) => id))
    expect(visibleRows(tree, expanded, 'Eng/Platform').map((r) => [r.entry.path, r.level])).toEqual([
      ['Eng/Platform/Search', 1],
      ['Eng/Platform/Search/Rank.md', 2],
    ])
    expect(ancestorsOf(tree, 'Eng/Platform/Search').map((e) => e.path)).toEqual([
      'Eng',
      'Eng/Platform',
      'Eng/Platform/Search',
    ])
  })

  it('falls back to the nearest visible ancestor folder when a focused folder disappears', () => {
    const choices = new Map([['Eng/Platform', true]])
    const tree = organize(deep, '', { choices })
    expect(nearestVisibleFolder(tree, 'Eng/Platform/Search')?.path).toBe('Eng')
    expect(nearestVisibleFolder(tree, 'Eng')).toBeUndefined()
  })
})
