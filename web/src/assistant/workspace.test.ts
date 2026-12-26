import { describe, expect, it, vi } from 'vitest'
import type { Entry, Thread, VaultAction } from '../api'
import type { AssistantProps } from './types'
import { editOpenFile } from '../editor/parts/fullView'
import { changeIcon } from '../icons/pageIcons'
import { copyAsset } from '../sync/copyAsset'
import { project } from '../sync/model'
import { validatePath } from '../vault/validation'
import { file, note } from './testing'
import { changeCanvas, createCanvas } from './canvas'
import { prepareWorkspace } from './workspace'

vi.mock('./canvas', () => ({ changeCanvas: vi.fn(), createCanvas: vi.fn() }))
vi.mock('../editor/parts/fullView', () => ({ editOpenFile: vi.fn() }))
vi.mock('../icons/pageIcons', () => ({ changeIcon: vi.fn() }))
vi.mock('../sync/copyAsset', () => ({ copyAsset: vi.fn(async (_vault, _from, path) => ({ path })) }))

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

it('changes nothing when a later operation cannot work', async () => {
  const taken = setup('A.md', 'B.md')
  await expect(taken.run(move('A.md', 'C.md'), move('B.md', 'C.md'))).rejects.toThrow('already exists')
  expect(taken.vault.move).not.toHaveBeenCalled()

  // The first operation creates the folder the second one asks for.
  const parent = setup()
  await expect(
    parent.run({ kind: 'create_note', path: 'New/A.md', text: '' }, { kind: 'create_folder', path: 'New' }),
  ).rejects.toThrow('already exists')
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
  expect(changeCanvas).toHaveBeenCalledWith(vault, entry.id, canvas)
  expect(createCanvas).toHaveBeenCalledWith(vault, 'assets/New.excalidraw', canvas, undefined)
  await expect(test.run({ kind: 'create_canvas', path: 'Plan.excalidraw', canvas })).rejects.toThrow(
    'already exists',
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
  expect(copyAsset).toHaveBeenCalledWith(test.vault, picture, 'Work/photo.png')
  // A scheduled task must not take a version that the assistant brings back for the owner's words.
  expect(test.vault.restore).toHaveBeenCalledWith(
    picture.id,
    { id: picture.id, kind: 'asset', revision: 3 },
    true,
  )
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
  await expect(taken.run({ kind: 'restore', path: 'A.md', entry: old })).rejects.toThrow('already exists')

  // A move only needs the file to be where it was.
  const before = file('A.md', { hash: 'before' })
  expect(await newer.run({ kind: 'move', path: 'A.md', to: 'B.md', entry: before })).toEqual(['B.md'])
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
