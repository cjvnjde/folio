import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import { compare } from './exchange'
import { OfflineCopy } from './offlineCopy'
import { inTurn } from './inTurn'
import { Repository } from './storage'
import { deferred, FakeServer, freeze, session } from './testing'

const signal = new AbortController().signal

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function device(vaultId: string, notes: Record<string, string> = {}) {
  vi.stubGlobal('navigator', { onLine: true })
  const server = new FakeServer(session(vaultId), notes)
  const repo = new Repository()
  await repo.start(server.session)
  const failed = vi.fn()
  const copy = new OfflineCopy(repo, vaultId, {
    changed: () => {},
    failed,
    retry: () => void update(),
    completed: async (cursor) => {
      await repo.configure([''], cursor)
    },
  })
  /** Compares with the server and lets the copy know. */
  async function update() {
    const last = await repo.snapshot()
    const head = await compare(last, signal)
    await repo.accept(last.cursor, { ...head, offset: 0 }, [], [])
    server.requests.length = 0
    copy.update(await repo.snapshot())
  }
  const settled = () => vi.waitFor(() => expect(copy.busy).toBe(false), { interval: 1 })
  return { server, repo, copy, failed, update, settled }
}

it('brings the whole vault to the device, then only what is new', async () => {
  const { server, repo, update, settled } = await device('all', { 'A.md': 'one' })
  server.attach('photo.png')
  await update()
  await settled()
  expect((await repo.document('A.md'))?.text).toBe('one')
  expect(await (await repo.blob('photo.png'))?.blob.text()).toBe('bytes')
  expect((await repo.snapshot()).pins).toEqual([''])

  server.attach('new.png')
  await update()
  await settled()
  expect(server.requests).toEqual(['/api/assets/new.png'])

  await update()
  expect(server.requests).toEqual([])
})

it('gets a file again when an earlier version of it was restored', async () => {
  const { server, repo, update, settled } = await device('restored')
  const board = async () => (await repo.blob('board.excalidraw'))?.blob.text()
  server.attach('board.excalidraw', 'first')
  await update()
  await settled()
  server.attach('board.excalidraw', 'second')
  await update()
  await settled()
  expect(await board()).toBe('second')
  server.attach('board.excalidraw', 'first')
  await update()
  await settled()
  expect(await board()).toBe('first')
})

it('leaves the download to a tab that is at it, but not to one that the browser froze', async () => {
  const locks = navigator.locks
  const { server, repo, copy, update, settled } = await device('one-tab', { 'A.md': 'one' })
  vi.stubGlobal('navigator', { locks })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const done = deferred<void>()
  const working = inTurn({ name: 'one-tab', signal, alive: async () => {} }, () => done.promise)
  await update()
  await settled()
  expect(server.requests).toEqual([])
  done.resolve()
  await working

  const frozen = freeze('one-tab')
  await update()
  await vi.advanceTimersByTimeAsync(5000)
  await vi.waitFor(() => expect(copy.busy).toBe(false))
  expect((await repo.document('A.md'))?.text).toBe('one')
  await expect(frozen).rejects.toThrow()
})

it('goes on where it stopped, a while after a failure', async () => {
  const { server, repo, copy, failed, update } = await device('resumed')
  for (const name of ['a.png', 'b.png', 'c.png']) server.attach(name)
  server.intercept = (path) => {
    if (path === '/api/assets/c.png') throw new TypeError('Connection lost')
    return undefined
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await update()
  await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce())
  expect(copy.error).toContain('cannot be reached')
  expect((await repo.snapshot()).pins).toBeUndefined()

  server.intercept = () => undefined
  await update()
  expect(server.requests).toEqual([])
  await vi.advanceTimersByTimeAsync(1500)
  await vi.waitFor(() => expect(copy.error).toBe(''))
  expect(server.requests).toEqual(['/api/assets/c.png'])
  expect((await repo.snapshot()).pins).toEqual([''])
})

it('gets all other files when the server can’t give one', async () => {
  const { server, repo, copy, update, settled } = await device('broken')
  const names = Array.from({ length: 9 }, (_, i) => `${i}.png`)
  for (const name of names) server.attach(name)
  server.intercept = (path) =>
    path === '/api/assets/0.png' ? Response.json({ error: 'Unreadable' }, { status: 500 }) : undefined
  await update()
  await settled()
  const here = await Promise.all(names.map((name) => repo.blob(name)))
  expect(here.map((file) => !!file)).toEqual([false, ...Array<boolean>(8).fill(true)])
  expect(copy.error).toBe('Could not download 0.png')
  expect((await repo.snapshot()).pins).toBeUndefined()
  copy.stop()
})

it('does not bring back a note that was deleted for good meanwhile', async () => {
  const { server, repo, update, settled } = await device('deleted', { 'A.md': 'one', 'B.md': 'two' })
  const answer = deferred<Response>()
  server.intercept = (path) => (path === '/api/documents' ? answer.promise : undefined)
  await update()
  await vi.waitFor(() => expect(server.requests).toContain('/api/documents'))
  const gone = Response.json([...server.files.values()])
  server.purge('A.md')
  server.intercept = () => undefined
  await update()
  answer.resolve(gone)
  await settled()
  expect(await repo.document('A.md')).toBeUndefined()
  expect((await repo.document('B.md'))?.text).toBe('two')
  expect((await repo.snapshot()).pins).toEqual([''])
})
