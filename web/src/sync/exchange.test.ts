import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import type { Entry, Thread } from '../api'
import { clearSizes, keepSizes, openSizes, readSizes } from './blockSizes'
import { compare, exchange } from './exchange'
import { overlay, project } from './model'
import { getPrivate, putPrivate, Repository, type Draft } from './storage'
import { base, edit, entry, FakeServer, head, session } from './testing'

const signal = new AbortController().signal

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  clearSizes()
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
  await expect(exchange(repo, await repo.snapshot(), 0, signal)).rejects.toThrow('cannot be reached')
  expect(await pending()).toEqual(['c.png'])
  await exchange(repo, await repo.snapshot(), 0, signal)
  expect(await pending()).toEqual([])
  expect(uploads).toBe(4)
})

it('does not take a note that vanishes between two uploads for a rejected upload', async () => {
  const { server, repo, pending } = await offline('vanished', ['a.png', 'b.png'])
  await repo.configure([''])
  server.write('New.md', 'text')
  server.intercept = (path) => {
    if (path === '/api/documents') return Response.json([])
    return path === '/api/files/New.md' ? Response.json({ error: 'Not found' }, { status: 404 }) : undefined
  }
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

it('sends the rest when the bytes of an upload are gone from this device', async () => {
  const { server, repo, pending } = await offline('lost', ['a.png', 'b.png'])
  const read = repo.blob.bind(repo)
  vi.spyOn(repo, 'blob').mockImplementation(async (id) => (id === 'a.png' ? undefined : read(id)))
  await exchange(repo, await repo.snapshot(), 0, signal)
  expect(await pending()).toEqual(['a.png'])
  expect([...server.files.keys()]).toEqual(['b.png'])
  const { blocked } = await repo.snapshot()
  expect(blocked).toEqual([
    { id: 'a.png', path: 'a.png', purged: false, reason: 'its content is missing on this device' },
  ])
})

it('does not publish attachment references after an interrupted upload; retries the same operation first', async () => {
  const repo = new Repository(),
    s = session('files')
  await repo.start(s)
  const asset = await repo.append(
    { ...edit, opId: 'blob', kind: 'asset', entityId: 'asset', fileKind: 'asset', path: 'x.png' },
    new Blob(['bytes']),
  )
  const note = await repo.append({ ...edit, text: '![x](x.png)' })
  const fresh = new Repository()
  const before = await fresh.start(s)
  const fail = vi.fn().mockRejectedValue(new TypeError('offline'))
  vi.stubGlobal('fetch', fail)
  await expect(exchange(fresh, before, 0, signal)).rejects.toThrow('cannot be reached')
  expect(fail).toHaveBeenCalledTimes(1)
  expect(fail.mock.calls[0][0]).toBe('/api/assets')
  expect((await fresh.snapshot()).pending).toEqual([asset, note])
  const request = vi.fn(async (path: string, init: RequestInit) => {
    if (path === '/api/assets') {
      const data = init.body as FormData
      expect(await (data.get('file') as Blob).text()).toBe('bytes')
      expect(JSON.parse(data.get('operation') as string).opId).toBe(asset.opId)
      return Response.json({ id: 'asset', opId: asset.opId, hash: 'bytes' })
    }
    if (path === '/api/sync') return Response.json({ receipts: [{ opId: note.opId }] })
    if (path === '/api/tree') return Response.json(head)
    if (path === '/api/documents') return Response.json([{ ...base, text: note.text }])
    throw Error(path)
  })
  vi.stubGlobal('fetch', request)
  await exchange(fresh, before, 0, signal)
  expect(request.mock.calls.slice(0, 2).map(([path]) => path)).toEqual(['/api/assets', '/api/sync'])
  expect((await fresh.snapshot()).pending).toEqual([])
  expect((await fresh.document('n'))?.text).toBe(note.text)
})

it('pulls the entire tail even if a size-limited page contains just one receipt', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ cursor: 2, receipts: [{ ...entry, cursor: 2, revision: 2 }] }))
    .mockResolvedValueOnce(
      Response.json({ cursor: 3, receipts: [{ ...entry, cursor: 3, revision: 3, path: 'Renamed.md' }] }),
    )
    .mockResolvedValueOnce(Response.json({ cursor: 3, receipts: [] }))
  vi.stubGlobal('fetch', fetch)
  const result = await compare({ ...head, pending: [] }, signal)
  expect(result.cursor).toBe(3)
  expect(result.entries).toEqual([{ ...entry, revision: 3, path: 'Renamed.md' }])
})

it('refreshes a reset cursor without replacing offline moves or text', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ error: 'reset' }, { status: 410 }))
    .mockResolvedValueOnce(Response.json({ entries: [entry], cursor: 0 }))
  vi.stubGlobal('fetch', fetch)
  const pending = [
    { ...edit, deviceSequence: 1 },
    { ...edit, opId: 'op-2', kind: 'move' as const, path: 'B.md', deviceSequence: 2 },
  ]
  const fresh = await compare({ ...head, pending }, signal)
  expect(fresh.cursor).toBe(0)
  const [moved] = project({ ...fresh, pending })
  expect(overlay(moved, base, pending)).toMatchObject({ path: 'B.md', text: 'one' })
})

it.each([true, false])(
  'drops purged offline content but keeps trashed references (trusted: %s)',
  async (trusted) => {
    const s = session(`purge-${trusted}`, trusted)
    const repo = new Repository()
    await repo.start(s)
    const photo = { path: 'assets/photo.png', width: 30, height: 20 }
    const asset: Entry = { ...entry, ...photo, id: 'img', kind: 'asset' }
    const trashed = { ...entry, deleted: true }
    await repo.accept(-1, { ...head, entries: [trashed, asset] }, [base], [])
    await repo.pin(asset, new Blob(['photo']))
    if (trusted) await putPrivate(s, 'chat:n', ['private'])
    openSizes(false)
    const size = { id: 's', kind: 'embed', from: 0, to: 10, width: 300, height: 0, sent: true }
    for (const id of ['n', 'other']) keepSizes(id, [size])
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({}, { status: 410 }))
      .mockResolvedValueOnce(Response.json({ entries: [asset], cursor: 2 }))
      .mockResolvedValueOnce(Response.json({}, { status: 410 }))
      .mockResolvedValueOnce(Response.json({ entries: [], cursor: 3 }))
    vi.stubGlobal('fetch', fetch)
    await exchange(repo, await repo.snapshot(), 0, signal)
    expect(await repo.document('n')).toBeUndefined()
    if (trusted) expect(await getPrivate(s, 'chat:n')).toBeUndefined()
    expect(['n', 'other'].map((id) => readSizes(id).length)).toEqual([0, 1])
    expect(await (await repo.blob('img'))?.blob.text()).toBe('photo')
    await exchange(repo, await repo.snapshot(), 0, signal)
    expect(await repo.blob('img')).toBeUndefined()
    expect((await repo.snapshot()).entries).toEqual([])
  },
)

it('isolates a rejected operation, retains its children and acknowledges an independent edit', async () => {
  const repo = new Repository()
  await repo.start(session('isolated'))
  const other = { ...base, id: 'b', path: 'B.md' }
  await repo.accept(-1, { ...head, entries: [entry, other] }, [base, other], [])
  const first = await repo.append(edit)
  const child = await repo.append({ ...edit, opId: 'child', parentOpId: first.opId, text: 'child' })
  const ok = await repo.append({ ...edit, opId: 'independent', entityId: other.id, path: other.path })
  const attempts: string[][] = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.startsWith('/api/changes')) return Response.json({ receipts: [], cursor: 1 })
    const { operations } = JSON.parse(init.body as string) as { operations: Draft[] }
    attempts.push(operations.map((o) => o.opId))
    return operations.some((o) => o.opId === first.opId)
      ? Response.json({ error: 'Operation rejected: the file is no text' }, { status: 422 })
      : Response.json({ receipts: [ok] })
  })
  await exchange(repo, await repo.snapshot(), 0, signal)
  expect(attempts).toEqual([[first.opId, child.opId, ok.opId], [first.opId], [ok.opId]])
  const saved = await repo.snapshot()
  expect(saved.blocked).toEqual([{ id: 'n', path: 'A.md', purged: false, reason: 'the file is no text' }])
  expect(saved.pending).toEqual([first, child])
})

it('accepts a verified prefix once and rekeys a purged edit chain without losing another upload', async () => {
  const repo = new Repository()
  await repo.start(session('recover'))
  await repo.accept(-1, head, [base], [])
  const prefix = await repo.append({ ...edit, entityId: 'live', opId: 'accepted' })
  const retired = await repo.append(edit)
  const asset = await repo.append(
    { ...edit, entityId: 'blob', opId: 'upload', kind: 'asset', path: 'image.png', fileKind: 'asset' },
    new Blob(['test']),
  )
  const child = await repo.append({
    ...edit,
    opId: 'end',
    parentOpId: retired.opId,
    text: 'one\n![test](image.png)',
  })
  let prefixCalls = 0
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/sync') {
      prefixCalls++
      return Response.json(
        { error: 'Item permanently deleted', receipts: [prefix], failedOpId: retired.opId, purged: true },
        { status: 404 },
      )
    }
    if (path === '/api/assets') return Response.json({ error: 'invalid' }, { status: 422 })
    return Response.json({ receipts: [], cursor: 1 })
  })
  await exchange(repo, await repo.snapshot(), 0, signal)
  await exchange(repo, await repo.snapshot(), 0, signal)
  expect(prefixCalls).toBe(1)
  const stored = await repo.snapshot()
  expect(stored.pending).toEqual([retired, asset, child])
  expect(stored.blocked?.[0].purged).toBe(true)
  await repo.recover('n', 'fresh', 'Recovered.md')
  const snapshot = await new Repository().start(session('recover'))
  const [create, upload, editAgain] = snapshot.pending
  expect(create).toMatchObject({ entityId: 'fresh', path: 'Recovered.md', kind: 'create', text: 'one' })
  expect(create.opId).not.toBe(retired.opId)
  expect(upload).toEqual(asset)
  expect(editAgain).toMatchObject({
    kind: 'edit',
    parentOpId: create.opId,
    entityId: 'fresh',
    text: child.text,
  })
  expect(snapshot.blocked?.map((b) => b.id)).toEqual(['blob'])
})

it('holds dependent references to rejected assets and lets unrelated text sync', async () => {
  const repo = new Repository()
  await repo.start(session('asset-block'))
  await repo.accept(-1, head, [base], [])
  const asset = await repo.append(
    { ...edit, entityId: 'blob', opId: 'upload', kind: 'asset', path: 'a file.png', fileKind: 'asset' },
    new Blob(['test']),
  )
  const linked = await repo.append({ ...edit, text: '![x](a%20file.png)' })
  const different = await repo.append({ ...edit, opId: 'other', entityId: 'different', text: 'independent' })
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/assets') return Response.json({ error: 'invalid' }, { status: 422 })
    if (path === '/api/sync') {
      expect(JSON.parse(init.body as string).operations).toEqual([different])
      return Response.json({ receipts: [different] })
    }
    return Response.json({ receipts: [], cursor: 1 })
  })
  await exchange(repo, await repo.snapshot(), 0, signal)
  expect((await repo.snapshot()).pending).toEqual([asset, linked])
})

it('fetches the dates that an older version did not store here', async () => {
  const server = new FakeServer(session('undated'), { 'A.md': 'one', 'B.md': 'two' })
  const repo = new Repository()
  await repo.start(server.session)
  const { editedAt: _, ...undated } = entry
  await repo.accept(-1, { ...head, cursor: 2, entries: [{ ...undated, id: 'A.md' }] }, [], [])
  await exchange(repo, await repo.snapshot(), 0, signal)
  expect((await repo.snapshot()).entries.map((e) => e.editedAt)).toEqual([server.now, server.now])
  server.requests.length = 0
  await exchange(repo, await repo.snapshot(), 0, signal)
  expect(server.requests).toEqual(['/api/changes?after=2'])
})

it('fetches the sizes of pictures that an older version did not store here, once', async () => {
  const server = new FakeServer(session('unmeasured'), { 'A.md': 'one' })
  server.attach('a.png')
  server.attach('damaged.png')
  Object.assign(server.files.get('a.png')!, { width: 30, height: 20 })
  const repo = new Repository()
  await repo.start(server.session)
  const older = [...server.files.values()].map((file) => ({ ...file, width: undefined, height: undefined }))
  await repo.accept(-1, { ...head, cursor: 3, entries: older }, [], [])
  await exchange(repo, await repo.snapshot(), 0, signal)
  const width = async (id: string) => (await repo.snapshot()).entries.find((e) => e.id === id)!.width
  expect([await width('a.png'), await width('damaged.png')]).toEqual([30, 0])

  // The changes have those of later ones.
  server.attach('a.png', 'other')
  server.requests.length = 0
  for (let i = 0; i < 2; i++) await exchange(repo, await repo.snapshot(), 0, signal)
  expect(server.requests).not.toContain('/api/tree')
})

it('leaves out an edit that a later one replaced during the exchange, and keeps the order of the rest', async () => {
  const { server, repo, pending } = await offline('late', ['a.png'])
  for (const name of ['A.md', 'B.md', 'C.md']) server.write(name, 'start')
  const change = (opId: string, entityId: string) =>
    repo.append({ ...edit, opId, entityId, baseText: undefined })
  const first = await change('first', 'A.md')
  await change('second', 'B.md')
  await change('third', 'C.md')
  let sent: string[] = []
  server.intercept = async (path, init) => {
    // Typing goes on while the picture uploads.
    if (path === '/api/assets')
      await repo.append({ ...edit, opId: 'later', entityId: 'A.md', parentOpId: 'first' }, undefined, first)
    if (path !== '/api/sync') return undefined
    const { operations } = JSON.parse(init.body as string) as { operations: Draft[] }
    sent = operations.map((op) => op.opId)
    if (!sent.includes('third')) return undefined
    server.purge('C.md')
    return undefined
  }
  await exchange(repo, await repo.snapshot(), 0, signal)
  expect(server.stored.map((op) => op.opId)).toEqual(['a.png', 'second'])
  expect(await pending()).toEqual(['third', 'later'])
  await exchange(repo, await repo.snapshot(), 0, signal)
  expect(await pending()).toEqual(['third'])
  expect(server.files.get('A.md')?.text).toBe('one')
})

it('sends a comment that an earlier version kept with more than the server takes', async () => {
  const { server, repo, pending } = await offline('comment', [])
  server.write('A.md', 'start')
  const at = '2026-01-01T00:00:00Z'
  const answer = { id: 'a-ai', author: 'ai', text: 'Done.', at, cost: [], activity: [] }
  const thread = { id: 't', documentId: 'A.md', quote: 'start', prefix: '', suffix: '', messages: [answer] }
  await repo.append({
    ...edit,
    opId: 'comment',
    entityId: 'A.md',
    kind: 'thread',
    text: undefined,
    thread: thread as unknown as Thread,
  })
  await exchange(repo, await repo.snapshot(), 0, signal)
  expect(await pending()).toEqual([])
  expect(server.stored[0].thread?.messages).toEqual([{ id: 'a-ai', author: 'ai', text: 'Done.', at }])
})
