import { describe, expect, it, vi } from 'vitest'
import {
  fetchAssetVersion,
  getHistory,
  type Document,
  type Entry,
  type Revision,
  type Thread,
  type VaultAction,
} from '../../api'
import type { AssistantProps } from '../state/types'
import { editOpenFile } from '../../editor/parts/fullView'
import { RecentEditors } from '../../editor/recent'
import { emptySheet, printSheet } from '../../editor/sheet/sheetFile'
import { BufferText, Snapshots } from '../../editor/text/buffer'
import { changeIcon } from '../../icons/pageIcons'
import { copyAsset } from '../../sync/copyAsset'
import { changeSections } from '../../sync/folds'
import { project } from '../../sync/model'
import type { Patch } from '../../markdown/passages'
import { validatePath } from '../../vault/validation'
import { file, note } from '../testing'
import { changeCanvas, createCanvas } from './canvas'
import { prepareWorkspace } from './workspace'

vi.mock('../../api', async (original) => ({
  ...(await original<typeof import('../../api')>()),
  getHistory: vi.fn(async () => []),
  fetchAssetVersion: vi.fn(),
}))
vi.mock('./canvas', () => ({ changeCanvas: vi.fn(), createCanvas: vi.fn() }))
vi.mock('../../editor/parts/fullView', () => ({ editOpenFile: vi.fn() }))
vi.mock('../../icons/pageIcons', () => ({ changeIcon: vi.fn() }))
vi.mock('../../sync/folds', async (original) => ({
  ...(await original<typeof import('../../sync/folds')>()),
  changeSections: vi.fn(),
}))
vi.mock('../../sync/copyAsset', () => ({ copyAsset: vi.fn(async (_vault, _from, path) => ({ path })) }))

// A vault that refuses the same paths as the real one when a change is made.
function setup(...paths: string[]) {
  const vault = {
    entries: paths.map((path): Entry => file(path)),
    texts: {} as Record<string, string>,
    readAsset: async (id: string) => vault.texts[id],
    editAsset: vi.fn(async (id: string, change: (text: string) => Promise<string>) => {
      vault.texts[id] = await change(vault.texts[id])
    }),
    sync: async () => {},
    flush: async () => {},
    at: (path: string) => vault.entries.find((e) => !e.deleted && e.path === path),
    trash: vi.fn(async (id: string) => change({ kind: 'trash', entityId: id, opId: 'trash ' + id })),
    restore: vi.fn(async (id: string) => change({ kind: 'restore', entityId: id })),
    move: vi.fn(async (id: string, path: string) => {
      validatePath(vault.entries, path, vault.entries.find((e) => e.id === id)!.kind, id)
      change({ kind: 'move', entityId: id, path })
    }),
    upload: vi.fn(async (file: File, folder: string) => ({ path: `${folder}/${file.name}` })),
    create: vi.fn(async (path: string, fileKind: 'note' | 'folder') => {
      validatePath(vault.entries, path, fileKind)
      change({ kind: 'create', entityId: 'new ' + path, path, fileKind })
    }),
  }
  function change(op: object) {
    vault.entries = project({ entries: vault.entries, pending: [op as never] })
  }
  const props = { vault } as unknown as AssistantProps
  return {
    vault,
    props,
    run: async (...actions: VaultAction[]) => {
      for (const step of await prepareWorkspace(() => props, actions, new AbortController().signal))
        await step()
      return vault.entries.flatMap((e) => (e.deleted ? [] : e.path)).sort()
    },
  }
}
const move = (path: string, to: string): VaultAction => ({ kind: 'move', path, to, entry: file(path) })

it('checks each file operation against the vault as the ones before leave it', async () => {
  // A name that a move sets free.
  expect(
    await setup('Plan.md').run(move('Plan.md', 'Old plan.md'), {
      kind: 'create_note',
      path: 'Plan.md',
      text: '# New',
    }),
  ).toEqual(['Old plan.md', 'Plan.md'])
  // A folder that is made first, and a note that moves twice, once with its folder.
  expect(
    await setup('A.md', 'Work', 'Work/B.md').run(
      { kind: 'create_folder', path: 'Archive' },
      move('A.md', 'Archive/A.md'),
      move('Work', 'Archive/Work'),
      move('Work/B.md', 'Archive/B.md'),
    ),
  ).toEqual(['Archive', 'Archive/A.md', 'Archive/B.md', 'Archive/Work'])
})

it('changes the icon of a note where the changes before left it', async () => {
  vi.mocked(changeIcon).mockClear()
  const { run } = setup('A.md', 'B.md')
  await run(
    move('A.md', '🚀 A.md'),
    { kind: 'create_note', path: 'New.md', text: '' },
    { kind: 'icon', path: '🚀 A.md', entry: file('A.md') },
    // Its text changed meanwhile, but the picture is a file of its own.
    { kind: 'icon', path: 'B.md', entry: file('B.md', { hash: 'before' }), picture: 'UE5H' },
    { kind: 'icon', path: 'New.md', picture: 'UE5H' },
  )
  expect(vi.mocked(changeIcon).mock.calls.map(([, ...icon]) => icon)).toEqual([
    ['A.md', undefined],
    ['B.md', 'UE5H'],
    ['new New.md', 'UE5H'],
  ])
  await expect(run({ kind: 'icon', path: 'C.md', picture: 'UE5H' })).rejects.toThrow('C.md is gone')
})

it('collapses sections of any note, also of a new one or one that changed meanwhile', async () => {
  const { run } = setup('A.md', 'B.md')
  const folds = [{ section: 'one', turned: true }]
  await run(
    move('A.md', 'C.md'),
    { kind: 'create_note', path: 'New.md', text: '# One' },
    { kind: 'fold', path: 'C.md', entry: file('A.md'), folds },
    { kind: 'fold', path: 'B.md', entry: file('B.md', { hash: 'before' }), folds },
    { kind: 'fold', path: 'New.md', folds },
  )
  expect(vi.mocked(changeSections).mock.calls).toEqual([
    ['A.md', folds],
    ['B.md', folds],
    ['new New.md', folds],
  ])
  await expect(run({ kind: 'fold', path: 'D.md', folds })).rejects.toThrow('D.md is gone')
})

it('changes nothing when a later operation cannot work', async () => {
  const taken = setup('A.md', 'B.md')
  await expect(taken.run(move('A.md', 'C.md'), move('B.md', 'C.md'))).rejects.toThrow('already taken')
  expect(taken.vault.move).not.toHaveBeenCalled()

  // The first operation creates the folder the second one asks for.
  const parent = setup()
  await expect(
    parent.run({ kind: 'create_note', path: 'New/A.md', text: '' }, { kind: 'create_folder', path: 'New' }),
  ).rejects.toThrow('already taken')
  expect(parent.vault.create).not.toHaveBeenCalled()
})

it('changes canvases, also one that changed since the assistant saw it', async () => {
  const test = setup('Plan.excalidraw')
  const { vault } = test
  const entry = { ...vault.entries[0], hash: 'before' }
  const canvas = [{ id: 's', remove: ['a'] }]
  await test.run(
    { kind: 'edit_canvas', path: 'Plan.excalidraw', entry, canvas },
    { kind: 'create_canvas', path: 'assets/New.excalidraw', canvas },
  )
  expect(changeCanvas).toHaveBeenCalledWith(vault, entry.id, canvas, undefined)
  expect(createCanvas).toHaveBeenCalledWith(vault, 'assets/New.excalidraw', canvas, undefined, undefined)
  await expect(test.run({ kind: 'create_canvas', path: 'Plan.excalidraw', canvas })).rejects.toThrow(
    'already taken',
  )
  await expect(
    test.run({ kind: 'edit_canvas', path: 'Gone.excalidraw', entry: file('Gone.excalidraw'), canvas }),
  ).rejects.toThrow('gone')
})

const asset = (path: string, fields: Partial<Entry> = {}) => file(path, { kind: 'asset', ...fields })

it('changes the text of files, unless something else changed them', async () => {
  const test = setup()
  const { vault } = test
  const entry = asset('trails.csv')
  vault.entries.push(entry)
  vault.texts[entry.id] = 'Trail,Done\r\nPeneda,no\r\nPico,no\r\n'
  const edits = [
    { from: 19, to: 21, expected: 'no', replacement: 'yes' },
    { from: 32, to: 32, expected: '', replacement: 'Sintra,no\r\n' },
  ]
  await test.run({ kind: 'edit_file', path: entry.path, entry, edits })
  expect(vault.texts[entry.id]).toBe('Trail,Done\r\nPeneda,yes\r\nPico,no\r\nSintra,no\r\n')

  // The text is another one now.
  await expect(
    test.run({ kind: 'create_folder', path: 'New' }, { kind: 'edit_file', path: entry.path, entry, edits }),
  ).rejects.toThrow('do not match')
  expect(vault.create).not.toHaveBeenCalled()
  const older = { ...entry, revision: 0 }
  await expect(test.run({ kind: 'edit_file', path: entry.path, entry: older, edits: [] })).rejects.toThrow(
    'A target changed',
  )
})

it('changes a file where the owner looks at it, as a step to undo', async () => {
  const test = setup()
  const entry = asset('trails.csv')
  test.vault.entries.push(entry)
  test.vault.texts[entry.id] = 'a,b\n'
  const change = vi.fn(async (edit: (text: string) => string) => void edit('a,b\n'))
  vi.mocked(editOpenFile).mockReturnValueOnce(change)
  const edits = [{ from: 0, to: 1, expected: 'a', replacement: 'c' }]
  await test.run({ kind: 'edit_file', path: entry.path, entry, edits })
  expect(editOpenFile).toHaveBeenCalledWith(entry.id)
  expect(change.mock.calls[0][0]('a,b\n')).toBe('c,b\n')
  expect(test.vault.editAsset).not.toHaveBeenCalled()
})

it('adds a new file with its text, unless its place is taken by then', async () => {
  const test = setup()
  const create: VaultAction = { kind: 'create_file', path: 'Trips/assets/Costs.sheet', text: '{}' }
  await test.run(create)
  const [[made, folder]] = test.vault.upload.mock.calls
  expect([made.name, await made.text(), folder]).toEqual(['Costs.sheet', '{}', 'Trips/assets'])
  test.vault.upload.mockResolvedValueOnce({ path: 'Trips/assets/Costs (2).sheet' })
  await expect(test.run(create)).rejects.toThrow('already exists')
  await expect(setup('Trips/assets/Costs.sheet').run(create)).rejects.toThrow('already taken')
  expect(test.vault.upload).toHaveBeenCalledTimes(2)
})

it('trashes, restores and copies files, also those that it just made', async () => {
  const test = setup('Old.md', 'Work', 'Work/B.md')
  const picture = asset('photo.png')
  const gone = file('Gone.md', { deleted: true })
  test.vault.entries.push(picture, gone)
  expect(
    await test.run(
      { kind: 'trash', path: 'Old.md', entry: file('Old.md') },
      { kind: 'create_folder', path: 'New' },
      { kind: 'move', path: 'New', to: 'Old.md copy' },
      { kind: 'trash', path: 'Old.md copy' },
      { kind: 'restore', path: 'Gone.md', entry: gone },
      { kind: 'copy', path: 'Work/photo.png', entry: picture },
      { kind: 'restore', path: 'photo.png', entry: picture, revision: 3 },
      { kind: 'move', path: 'photo.png', to: 'Work/old photo.png', entry: picture },
    ),
  ).toEqual(['Gone.md', 'Work', 'Work/B.md', 'Work/old photo.png'])
  expect(copyAsset).toHaveBeenCalledWith(test.vault, picture, 'Work/photo.png', undefined)
  // A scheduled task must not take a version that the assistant brings back for the owner's words.
  expect(test.vault.restore).toHaveBeenCalledWith(
    picture.id,
    { id: picture.id, kind: 'asset', revision: 3 },
    true,
  )
})

describe('older versions, and files in the trash', () => {
  // What the server has of each version, as "table.csv@1".
  function versions(contents: Record<string, BlobPart>) {
    vi.mocked(fetchAssetVersion).mockImplementation(async ({ path }, revision) => {
      const content = contents[`${path}@${revision}`]
      if (content === undefined) throw new Error(`Could not download ${path}`)
      return new Blob([content])
    })
  }

  it('changes a file that comes back before, but only if its text is the one that was seen', async () => {
    const entry = asset('trails.csv', { revision: 4, deleted: true })
    const restore: VaultAction = { kind: 'restore', path: entry.path, entry }
    const change: VaultAction = {
      kind: 'edit_file',
      path: entry.path,
      entry,
      edits: [{ from: 2, to: 3, expected: 'b', replacement: 'c' }],
    }
    const test = setup()
    test.vault.entries.push(entry)
    test.vault.texts[entry.id] = 'a,b\n'
    versions({ 'trails.csv@4': '\ufeffa,b\n' })
    expect(await test.run(restore, change)).toEqual(['trails.csv'])
    expect(test.vault.texts[entry.id]).toBe('a,c\n')

    const other = setup()
    other.vault.entries.push(entry)
    versions({ 'trails.csv@4': 'x,y\n' })
    await expect(other.run(restore, change)).rejects.toThrow('do not match')
    versions({})
    await expect(other.run(restore, change)).rejects.toThrow('Could not download')
    expect(other.vault.restore).not.toHaveBeenCalled()
  })

  it('changes cells of a sheet, and keeps what the owner typed into others meanwhile', async () => {
    const sheet = (cells: Record<string, number>) =>
      printSheet({ ...emptySheet(), tabs: [{ id: 'one', name: 'Costs', cells }] })
    const entry = asset('Costs.sheet')
    const seen = sheet({ A1: 1, A2: 2 })
    versions({ 'Costs.sheet@1': seen })
    const at = seen.indexOf('1', seen.indexOf('"A1"') + 4)
    const edits = [{ from: at, to: at + 1, expected: '1', replacement: '10' }]
    const change: VaultAction = { kind: 'edit_file', path: entry.path, entry, edits }
    const test = setup()
    test.vault.entries.push({ ...entry, revision: 2, hash: 'typed' })
    test.vault.texts[entry.id] = sheet({ A1: 1, A2: 2, A3: 3 })
    await test.run(change)
    expect(test.vault.texts[entry.id]).toBe(sheet({ A1: 10, A2: 2, A3: 3 }))
  })

  it('starts the changes of a canvas from an older version, unless others drew on it since', async () => {
    vi.mocked(changeCanvas).mockClear()
    const test = setup()
    const entry = asset('Plan.excalidraw', { revision: 3 })
    const canvas = [{ id: 's', remove: ['a'] }]
    const change: VaultAction = { kind: 'edit_canvas', path: entry.path, entry, canvas, revision: 1 }
    test.vault.entries.push(entry)
    versions({ 'Plan.excalidraw@1': 'the first one' })
    // Only its content counts, so another name is fine.
    test.vault.entries = [{ ...entry, path: 'Trip.excalidraw', revision: 4 }]
    await test.run(change)
    expect(changeCanvas).toHaveBeenCalledExactlyOnceWith(test.vault, entry.id, canvas, 'the first one')

    test.vault.entries = [{ ...entry, hash: 'drawn meanwhile', revision: 4 }]
    await expect(test.run(change)).rejects.toThrow('A target changed')
    expect(changeCanvas).toHaveBeenCalledOnce()
  })

  it('copies an older version, whatever became of the original', async () => {
    vi.mocked(copyAsset).mockClear()
    vi.mocked(createCanvas).mockClear()
    const test = setup()
    const { vault } = test
    const table = asset('table.csv', { revision: 3 })
    const plan = asset('Plan.excalidraw', { revision: 3 })
    vault.entries.push({ ...table, hash: 'newer', revision: 5 }, { ...plan, hash: 'newer', revision: 5 })
    versions({ 'table.csv@1': 'a,b\n', 'Plan.excalidraw@2': 'drawn' })
    await test.run(
      { kind: 'copy', path: 'Copy.csv', entry: table, revision: 1 },
      { kind: 'create_canvas', path: 'Copy.excalidraw', entry: plan, revision: 2 },
    )
    const [, , path, content] = vi.mocked(copyAsset).mock.lastCall!
    expect([path, await content?.text()]).toEqual(['Copy.csv', 'a,b\n'])
    expect(createCanvas).toHaveBeenCalledWith(vault, 'Copy.excalidraw', [], plan, 'drawn')
    // The newest version is another one than the assistant saw.
    await expect(test.run({ kind: 'copy', path: 'Next.csv', entry: table })).rejects.toThrow(
      'A target changed',
    )

    versions({ 'table.csv@1': 'a,b\n' })
    await expect(
      test.run(
        { kind: 'create_folder', path: 'New' },
        { kind: 'copy', path: 'Next.csv', entry: table, revision: 1 },
        { kind: 'create_canvas', path: 'Next.excalidraw', entry: plan, revision: 2 },
      ),
    ).rejects.toThrow('Could not download')
    expect(vault.create).not.toHaveBeenCalled()
  })
})

it('leaves files alone that changed, went away or came back meanwhile', async () => {
  const newer = setup('A.md')
  await expect(
    newer.run({ kind: 'trash', path: 'A.md', entry: file('A.md', { hash: 'before' }) }),
  ).rejects.toThrow('A target changed')
  expect(newer.vault.trash).not.toHaveBeenCalled()
  await expect(
    newer.run({ kind: 'restore', path: 'A.md', entry: file('A.md', { deleted: true }) }),
  ).rejects.toThrow('A target changed')

  // The place of a file in the trash is taken.
  const taken = setup('A.md')
  const old = file('A.md', { id: 'old', deleted: true })
  taken.vault.entries.push(old)
  await expect(taken.run({ kind: 'restore', path: 'A.md', entry: old })).rejects.toThrow('already taken')

  // A move only needs the file to be where it was.
  const before = file('A.md', { hash: 'before' })
  expect(await newer.run({ kind: 'move', path: 'A.md', to: 'B.md', entry: before })).toEqual(['B.md'])
})

describe('the text of other notes', () => {
  const seen = 'One line.\r\n\r\nAnother line.\r\n'
  const newer = 'One line.\r\n\r\nA new one.\r\n\r\nAnother line.\r\n'

  // Notes that have these texts now. The assistant saw the text above in all of them.
  function notes(texts: Record<string, string>, open?: string) {
    const test = setup()
    const docs = Object.entries(texts).map(([path, text]): Document => {
      const now = text === seen ? {} : { revision: 3, hash: 'newer' }
      return note(text, { ...file(path), ...now })
    })
    test.vault.entries.push(...docs)
    const read = (id: string) => docs.find((doc) => doc.id === id)!
    const editNote = vi.fn(async (id: string, change: (text: string) => string, _assisted?: boolean) => {
      read(id).text = change(read(id).text)
    })
    const editor = {
      apply: vi.fn((base: string, patches: Patch[]) => {
        const doc = read(open!)
        const change = new Snapshots().prepare(base, patches, new BufferText(doc.text))
        if (change) doc.text = change.source.text
        return !!change
      }),
    }
    const recent = new RecentEditors()
    Object.assign(test.vault, { read: async (id: string) => read(id), editNote, doc: open && read(open) })
    Object.assign(test.props, { recent, editor: { current: open ? editor : null } })
    return { ...test, editNote, editor, recent, text: (path: string) => read(path).text }
  }
  const edit = (path: string): VaultAction => ({
    kind: 'edit',
    path,
    entry: file(path),
    edits: [{ from: 13, to: 26, expected: 'Another line.', replacement: 'The last line.' }],
  })
  const version = { ...file('A.md'), text: seen } as Revision

  it('changes what the assistant saw, and marks it as its words', async () => {
    const { run, text, editNote, recent } = notes({ 'A.md': seen })
    vi.mocked(getHistory).mockClear()
    await run(edit('A.md'))
    expect(text('A.md')).toBe('One line.\r\n\r\nThe last line.\r\n')
    // A scheduled task must not take it for the words of the owner.
    expect(editNote).toHaveBeenCalledWith('A.md', expect.any(Function), true)
    expect(getHistory).not.toHaveBeenCalled()
    expect(recent.take('A.md', text('A.md'))).toBeDefined()
  })

  it('keeps what was written in a note meanwhile, open or not', async () => {
    vi.mocked(getHistory).mockResolvedValue([version])
    const both = 'One line.\r\n\r\nA new one.\r\n\r\nThe last line.\r\n'
    const closed = notes({ 'A.md': newer })
    await closed.run(edit('A.md'))
    expect(getHistory).toHaveBeenCalledWith('A.md', 2, expect.any(AbortSignal))
    expect(closed.text('A.md')).toBe(both)
    // It can be undone once the note is open again.
    expect(closed.recent.take('A.md', both)).toBeDefined()

    const open = notes({ 'A.md': newer }, 'A.md')
    await open.run(edit('A.md'))
    expect(open.text('A.md')).toBe(both)
    expect(open.editNote).not.toHaveBeenCalled()
  })

  it('also finds the passage when the note changes once more before its turn', async () => {
    vi.mocked(getHistory).mockResolvedValue([version])
    const { run, text, editNote } = notes({ 'A.md': newer, 'B.md': seen })
    const change = editNote.getMockImplementation()!
    editNote.mockImplementationOnce(async (...first) => {
      await change(...first)
      await change('B.md', (text) => 'Title\r\n\r\n' + text)
    })
    await run(edit('A.md'), edit('B.md'))
    expect(text('B.md')).toBe('Title\r\n\r\nOne line.\r\n\r\nThe last line.\r\n')
  })

  it.each([undefined, 'B.md'])('changes no note when one has other words in the passage', async (open) => {
    vi.mocked(getHistory).mockImplementation(async (id) => [{ ...version, ...file(id) }])
    const { run, text, editNote, editor } = notes(
      { 'A.md': newer, 'B.md': seen.replace('Another', 'My') },
      open,
    )
    await expect(run(edit('A.md'), edit('B.md'))).rejects.toThrow('no longer matches the note')
    await expect(run(edit('B.md'), edit('A.md'))).rejects.toThrow('no longer matches the note')
    expect(text('A.md')).toBe(newer)
    expect(editNote).not.toHaveBeenCalled()
    expect(editor.apply).not.toHaveBeenCalled()
  })

  it('changes nothing without the text that the assistant saw', async () => {
    const { run, editNote } = notes({ 'A.md': newer })
    vi.mocked(getHistory).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(run(edit('A.md'))).rejects.toThrow('A target changed')
    // The history doesn't have it any more.
    vi.mocked(getHistory).mockResolvedValueOnce([])
    await expect(run(edit('A.md'))).rejects.toThrow('A target changed')
    vi.mocked(getHistory).mockResolvedValueOnce([{ ...version, revision: 0 }])
    await expect(run(edit('A.md'))).rejects.toThrow('A target changed')
    expect(editNote).not.toHaveBeenCalled()
  })

  it('changes a note that comes back from the trash before', async () => {
    const gone = file('A.md', { revision: 2, deleted: true })
    const change = { ...edit('A.md'), entry: gone } as VaultAction
    const restore: VaultAction = { kind: 'restore', path: 'A.md', entry: gone }
    const trashed = () => {
      const test = notes({ 'A.md': seen })
      Object.assign(test.vault.entries[0], gone)
      // The real vault doesn't read what is in the trash either.
      const { read } = test.vault as unknown as { read: (id: string) => Promise<Document> }
      const live = async (id: string) => {
        if (test.vault.entries.find((e) => e.id === id)?.deleted) throw new Error('In the trash')
        return read(id)
      }
      return Object.assign(test, { reads: Object.assign(test.vault, { read: vi.fn(live) }).read })
    }
    const there = { ...version, revision: 2, deleted: true }
    vi.mocked(getHistory).mockReset().mockResolvedValue([there])
    const test = trashed()
    expect(await test.run(restore, change)).toEqual(['A.md'])
    expect(getHistory).toHaveBeenCalledWith('A.md', 3, expect.any(AbortSignal))
    expect(test.text('A.md')).toBe('One line.\r\n\r\nThe last line.\r\n')
    expect(test.reads).not.toHaveBeenCalled()
    expect(test.recent.take('A.md', test.text('A.md'))).toBeDefined()

    vi.mocked(getHistory).mockResolvedValue([{ ...there, text: 'Other words.' }])
    const other = trashed()
    await expect(other.run(restore, change)).rejects.toThrow('do not match')
    expect(other.vault.restore).not.toHaveBeenCalled()
    // Someone else took it out of the trash.
    const live = notes({ 'A.md': seen })
    await expect(live.run(change)).rejects.toThrow('A target changed')
  })

  it('leaves a note alone that has another place now', async () => {
    const { run, vault, editNote } = notes({ 'A.md': seen })
    vault.entries[0].path = 'B.md'
    await expect(run(edit('A.md'))).rejects.toThrow('A target changed')
    expect(editNote).not.toHaveBeenCalled()
  })
})

describe('discussions', () => {
  const at = '2026-01-01T00:00:00Z'
  const thread = (fields: Partial<Thread> = {}): Thread => ({
    id: 't',
    documentId: 'page',
    baseRevision: 1,
    from: 6,
    to: 11,
    quote: 'world',
    visible: 'world',
    prefix: 'hello ',
    suffix: '',
    status: 'open',
    updatedAt: at,
    messages: [{ id: 'first', author: 'Owner', text: 'Which one?', at }],
    ...fields,
  })
  const said = (id: string) => ({ id, author: 'AI', text: id, at })

  function discussing(text: string, threads: Thread[]) {
    const test = setup()
    const doc = note(text, { threads })
    test.vault.entries.push(doc)
    const vault = Object.assign(test.vault, {
      read: async () => doc,
      thread: vi.fn(async (_thread: Thread) => {}),
      deleteThread: vi.fn(async (_thread: Thread) => {}),
    })
    return { ...test, vault, entry: note('hello world') }
  }

  it('keeps what others said while the assistant wrote', async () => {
    const live = thread({ from: 9, to: 14, messages: [...thread().messages, said('meanwhile')] })
    const { run, vault, entry } = discussing('Oh, hello world', [live])
    const answered = thread({ status: 'resolved', messages: [...thread().messages, said('answer')] })
    await run({ kind: 'thread', path: 'Page.md', entry, thread: answered })
    const [saved] = vault.thread.mock.lastCall!
    expect(saved).toMatchObject({ from: 9, to: 14, status: 'resolved' })
    expect(saved.messages.map((m) => m.id)).toEqual(['first', 'meanwhile', 'answer'])
  })

  it('finds the passage of a new one in a text that changed', async () => {
    const { run, vault, entry } = discussing('Oh, hello world', [])
    await run({ kind: 'thread', path: 'Page.md', entry, thread: thread(), anchored: true })
    expect(vault.thread.mock.lastCall![0]).toMatchObject({ from: 10, to: 15, quote: 'world' })

    const gone = discussing('hello there', [])
    await expect(
      gone.run({ kind: 'thread', path: 'Page.md', entry, thread: thread(), anchored: true }),
    ).rejects.toThrow('The passage of a comment changed.')
  })

  it('does not bring back one that the owner deleted', async () => {
    const { run, vault, entry } = discussing('hello world', [])
    await expect(run({ kind: 'thread', path: 'Page.md', entry, thread: thread() })).rejects.toThrow('gone')
    await run({ kind: 'delete_thread', path: 'Page.md', entry, thread: thread() })
    expect(vault.thread).not.toHaveBeenCalled()
    expect(vault.deleteThread).not.toHaveBeenCalled()
  })

  it('can be about a note that the assistant just made', async () => {
    const { run, vault } = discussing('hello world', [])
    await run(
      { kind: 'create_note', path: 'New.md', text: 'hello world' },
      { kind: 'thread', path: 'New.md', thread: thread({ documentId: '' }), anchored: true },
    )
    expect(vault.thread.mock.lastCall![0]).toMatchObject({ documentId: 'new New.md', from: 6 })
  })
})
