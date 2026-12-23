import { expect, it, vi } from 'vitest'
import type { Entry, VaultAction } from '../api'
import type { AssistantProps } from './types'
import { project } from '../sync/model'
import { validatePath } from '../vault/validation'
import { prepareWorkspace } from './workspace'

const entry = (path: string): Entry => ({
  id: path,
  path,
  kind: path.endsWith('.md') ? 'note' : 'folder',
  revision: 1,
  size: 1,
  hash: path,
})

// A vault that refuses the same paths as the real one when a change is made.
function setup(...paths: string[]) {
  const vault = {
    entries: paths.map(entry),
    sync: async () => {},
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
    async run(...actions: VaultAction[]) {
      for (const step of await prepareWorkspace(() => props, actions, new AbortController().signal))
        await step()
      return vault.entries.map((e) => e.path).sort()
    },
  }
}
const move = (path: string, to: string): VaultAction => ({ kind: 'move', path, to, entry: entry(path) })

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
