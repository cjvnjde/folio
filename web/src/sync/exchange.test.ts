import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import { exchange } from './exchange'
import { Repository } from './storage'
import { edit, FakeServer, session } from './testing'

const signal = new AbortController().signal

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function offline(vaultId: string, uploads: string[]) {
  const server = new FakeServer(session(vaultId))
  const repo = new Repository()
  await repo.start(server.session)
  for (const name of uploads)
    await repo.append(
      { ...edit, opId: name, entityId: name, kind: 'asset', fileKind: 'asset', path: name, baseRevision: 0 },
      new Blob(['bytes']),
    )
  const pending = async () => (await repo.snapshot()).pending.map((op) => op.opId)
  return { server, repo, pending }
}

it('sends a finished upload only once, even when a later one fails', async () => {
  const { server, repo, pending } = await offline('uploads', ['a.png', 'b.png', 'c.png'])
  let uploads = 0
  server.intercept = (path) => {
    if (path === '/api/assets' && ++uploads === 3) throw new TypeError('Connection lost')
    return undefined
  }
  await expect(exchange(repo, await repo.snapshot(), 0, signal)).rejects.toThrow('Connection lost')
  expect(await pending()).toEqual(['c.png'])
  await exchange(repo, await repo.snapshot(), 0, signal)
  expect(await pending()).toEqual([])
  expect(uploads).toBe(4)
})

it('does not take a note that vanishes between two uploads for a rejected upload', async () => {
  const { server, repo, pending } = await offline('vanished', ['a.png', 'b.png'])
  await repo.configure([''])
  server.write('New.md', 'text')
  server.intercept = (path) =>
    path === '/api/files/New.md' ? Response.json({ error: 'Not found' }, { status: 404 }) : undefined
  await expect(exchange(repo, await repo.snapshot(), 0, signal)).rejects.toThrow('Not found')
  expect((await repo.snapshot()).blocked).toBeUndefined()
  expect(await pending()).toEqual(['a.png', 'b.png'])
})

it('clears an item that needed recovery once the server takes it', async () => {
  const { server, repo, pending } = await offline('unblocked', ['a.png', 'b.png'])
  server.intercept = (path) =>
    path === '/api/assets' ? Response.json({ error: 'Too large' }, { status: 413 }) : undefined
  await exchange(repo, await repo.snapshot(), 0, signal)
  expect((await repo.snapshot()).blocked).toHaveLength(2)
  server.intercept = () => undefined
  await exchange(repo, await repo.snapshot(), 0, signal)
  expect(await pending()).toEqual([])
  expect((await repo.snapshot()).blocked).toEqual([])
})
