import 'fake-indexeddb/auto'
import { expect, it, onTestFinished, vi } from 'vitest'
import { clearDevice } from './device'
import { SafetyCopy } from './safetyCopy'
import { putPrivate, Repository } from './storage'
import { base, edit, session } from './testing'

async function openedBefore(vaultId: string) {
  const repo = new Repository()
  await repo.start(session(vaultId))
  await repo.cache(base)
  await putPrivate(session(vaultId), 'chat:n', ['a private question'])
  return repo
}

it('removes the notes of an earlier sign-in', async () => {
  const repo = await openedBefore('left')
  await clearDevice(session('left', false))
  expect(await repo.allDocuments()).toEqual([])
})

it('keeps everything while an edit has not reached the server', async () => {
  const repo = await openedBefore('unsent')
  await repo.append(edit)
  await expect(clearDevice(session('unsent', false))).rejects.toThrow('did not sync')
  expect(await repo.allDocuments()).toEqual([base])
  expect((await repo.snapshot()).pending).toHaveLength(1)
})

it('keeps what a tab that is out of sight did not store yet', async () => {
  const kept = new Map<string, string>()
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  }
  vi.stubGlobal(
    'localStorage',
    new Proxy(storage, {
      ownKeys: () => [...kept.keys()],
      getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
    }),
  )
  onTestFinished(() => void vi.unstubAllGlobals())
  const repo = await openedBefore('typed')
  const tab = new AbortController()
  const typed = new SafetyCopy()
  typed.start(session('typed'), tab.signal)
  await vi.waitFor(async () => expect((await navigator.locks.query()).held).toHaveLength(1))
  typed.keep([edit])
  await expect(clearDevice(session('typed', false))).rejects.toThrow('did not sync')
  expect(await repo.allDocuments()).toEqual([base])
  expect(kept.size).toBe(1)
  tab.abort()
})

it('leaves nothing behind on a device that had nothing', async () => {
  await clearDevice(session('new', false))
  expect((await indexedDB.databases()).map((database) => database.name)).not.toContain('folio:owner:new')
})
