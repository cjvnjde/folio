import 'fake-indexeddb/auto'
import { expect, it } from 'vitest'
import { clearDevice } from './device'
import { putPrivate, Repository } from './storage'
import { base, edit, session } from './testing'

async function kept(vaultId: string) {
  const repo = new Repository()
  await repo.start(session(vaultId))
  await repo.cache(base)
  await putPrivate(session(vaultId), 'chat:n', ['a private question'])
  return repo
}

it('removes the notes of an earlier sign-in', async () => {
  const repo = await kept('left')
  await clearDevice(session('left', false))
  expect(await repo.allDocuments()).toEqual([])
})

it('keeps everything while an edit has not reached the server', async () => {
  const repo = await kept('unsent')
  await repo.append(edit)
  await expect(clearDevice(session('unsent', false))).rejects.toThrow('did not sync')
  expect(await repo.allDocuments()).toEqual([base])
  expect((await repo.snapshot()).pending).toHaveLength(1)
})

it('leaves nothing behind on a device that had nothing', async () => {
  await clearDevice(session('new', false))
  expect((await indexedDB.databases()).map((database) => database.name)).not.toContain('folio:owner:new')
})
