import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import type { Document, Entry, Session, Thread } from '../types'
import { compare, exchange } from './exchange'
import { LocalIndex } from './index'
import { mapThreads, overlay, project, rebaseDraft } from './model'
import { getPrivate, putPrivate, Repository, type Draft } from './storage'

const session = (vaultId: string): Session => ({
  ownerId: 'owner',
  vaultId,
  deviceId: 'device',
  vaultName: 'Vault',
  trusted: true,
  ai: { configured: false, endpoint: '', model: '', models: {} },
  theme: 'system',
  vimMode: false,
  assets: '',
  uploadLimit: 1000,
  serverTime: '2026-01-01T00:00:00Z',
})
const entry: Entry = { id: 'n', kind: 'note', revision: 1, size: 5, hash: 'a', path: 'A.md' }
const edit: Draft = {
  kind: 'edit',
  opId: 'op-1',
  deviceId: 'device',
  entityId: 'n',
  baseRevision: 1,
  text: 'one',
  baseText: 'start',
  editedAt: '2026-01-01T00:00:00Z',
}
const base: Document = { ...entry, text: 'start', threads: [] }
const head = { cursor: 1, offset: 80, entries: [entry] }
const signal = new AbortController().signal

afterEach(() => vi.unstubAllGlobals())

it('keeps the child draft on reload when an older receipt races another tab', async () => {
  const s = session('race')
  const a = new Repository(),
    b = new Repository()
  await Promise.all([a.start(s), b.start(s)])
  await a.accept(-1, head, [base], [])
  const first = await a.append(edit)
  const next = await b.append({
    ...edit,
    opId: 'op-2',
    parentOpId: first.opId,
    baseText: undefined,
    text: 'two',
  })
  const accepted = { ...base, text: 'one plus remote', revision: 2 }
  await a.accept(1, { ...head, cursor: 2, entries: [accepted] }, [accepted], [first])
  expect(await b.accept(1, head, [base], [])).toBe(false)
  const restarted = new Repository()
  const snapshot = await restarted.start(s)
  expect(snapshot.pending).toEqual([next])
  expect(await restarted.document('n')).toEqual(accepted)
  expect(overlay(snapshot.entries[0], accepted, snapshot.pending)).toMatchObject({
    text: 'two',
    parentOpId: 'op-2',
  })
  expect(next.deviceSequence).toBeGreaterThan(first.deviceSequence)
})

it('allocates ordered sequences across concurrent tabs and scopes private data to owner and vault', async () => {
  const s = session('tabs')
  const a = new Repository(),
    b = new Repository()
  await Promise.all([a.start(s), b.start(s)])
  await Promise.all([a.append(edit), b.append({ ...edit, opId: 'op-2' })])
  const { pending } = await b.snapshot()
  expect(pending.map((op) => op.deviceSequence)).toEqual([1, 2])
  await putPrivate(s, 'chat', 'private')
  expect(await getPrivate({ ...s, ownerId: 'other' }, 'chat')).toBeUndefined()
  expect(await getPrivate({ ...s, vaultId: 'other' }, 'chat')).toBeUndefined()
  const shared = new Repository()
  const blank = await shared.start({ ...s, trusted: false })
  expect(blank.pending).toEqual([])
  await shared.append({ ...edit, opId: 'volatile' })
  expect((await a.snapshot()).pending).toEqual(pending)
  await expect(a.clear()).rejects.toThrow('pending')
  expect((await a.snapshot()).pending).toEqual(pending)
  await b.accept(-1, head, [base], pending)
  await a.clear()
  expect(await getPrivate(s, 'chat')).toBeUndefined()
  expect((await b.snapshot()).pending).toEqual([])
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
  await expect(exchange(fresh, before, 0, signal)).rejects.toThrow('offline')
  expect(fail).toHaveBeenCalledTimes(1)
  expect(fail.mock.calls[0][0]).toBe('/api/assets')
  expect((await fresh.snapshot()).pending).toEqual([asset, note])
  const request = vi.fn(async (path: string, init: RequestInit) => {
    if (path === '/api/assets') {
      const data = init.body as FormData
      expect(await (data.get('file') as Blob).text()).toBe('bytes')
      expect(JSON.parse(String(data.get('operation'))).opId).toBe(asset.opId)
      return Response.json({ id: 'asset', opId: asset.opId, hash: 'bytes' })
    }
    if (path === '/api/sync') return Response.json({ receipts: [{ opId: note.opId }] })
    if (path === '/api/tree') return Response.json(head)
    if (path === '/api/files/n') return Response.json({ ...base, text: note.text })
    throw Error(path)
  })
  vi.stubGlobal('fetch', request)
  await exchange(fresh, before, 0, signal)
  expect(request.mock.calls.slice(0, 2).map(([path]) => path)).toEqual(['/api/assets', '/api/sync'])
  expect((await fresh.snapshot()).pending).toEqual([])
  expect((await fresh.document('n'))?.text).toBe(note.text)
})

it('only releases unpinned attachment bytes after the upload is acknowledged', async () => {
  const repo = new Repository()
  await repo.start(session('unpin'))
  const asset: Entry = { ...entry, id: 'img', kind: 'asset', path: 'pics/img.png' }
  const op = await repo.append(
    { ...edit, opId: 'upload', entityId: asset.id, kind: 'asset', path: asset.path },
    new Blob(['pending']),
  )
  await repo.configure([])
  expect(await (await repo.blob(asset.id))?.blob.text()).toBe('pending')
  await repo.configure(['pics'])
  await repo.accept(-1, { ...head, entries: [asset] }, [], [op])
  expect(await (await repo.blob(asset.id))?.blob.text()).toBe('pending')
  await repo.configure([])
  expect(await repo.blob(asset.id)).toBeUndefined()
})

it('pulls the entire tail even if a size-limited page contains just one receipt', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ cursor: 2, receipts: [{ ...entry, cursor: 2, revision: 2 }] }),
    )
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

it.each([true, false])('drops purged offline content but keeps trashed references (trusted: %s)', async (trusted) => {
  const s = { ...session(`purge-${trusted}`), trusted }
  const repo = new Repository()
  await repo.start(s)
  const asset: Entry = { ...entry, id: 'img', kind: 'asset', path: 'assets/photo.png' }
  const trashed = { ...entry, deleted: true }
  await repo.accept(-1, { ...head, entries: [trashed, asset] }, [base], [])
  await repo.pin(asset, new Blob(['photo']))
  if (trusted) await putPrivate(s, 'chat:n', ['private'])
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({}, { status: 410 }))
    .mockResolvedValueOnce(Response.json({ entries: [asset], cursor: 2 }))
    .mockResolvedValueOnce(Response.json({}, { status: 410 }))
    .mockResolvedValueOnce(Response.json({ entries: [], cursor: 3 }))
  vi.stubGlobal('fetch', fetch)
  await exchange(repo, await repo.snapshot(), 0, signal)
  expect(await repo.document('n')).toBeUndefined()
  if (trusted) expect(await getPrivate(s, 'chat:n')).toBeUndefined()
  expect(await (await repo.blob('img'))?.blob.text()).toBe('photo')
  await exchange(repo, await repo.snapshot(), 0, signal)
  expect(await repo.blob('img')).toBeUndefined()
  expect((await repo.snapshot()).entries).toEqual([])
})

it('maps typing over disjoint accepted changes but leaves overlapping edits for server arbitration', () => {
  const submitted = 'Threshold 70%\\r\\nReviewer: Pat'
  const accepted = 'New threshold 75%\\r\\nReviewer: Pat'
  expect(rebaseDraft(submitted, 'Threshold 70%\\r\\nReviewer: Sam', accepted)).toBe(
    'New threshold 75%\\r\\nReviewer: Sam',
  )
  expect(rebaseDraft(submitted, 'Threshold 72%\\r\\nReviewer: Pat', accepted)).toBeUndefined()
  expect(rebaseDraft('xy', 'x1y', 'x2y')).toBeUndefined()
})

it('keeps exact content ahead of typo matches when searching the offline cache', () => {
  const near = { ...base, text: 'Installation guide' }
  const exact = { ...base, id: 'b', path: 'Setup/B.md', text: 'Read the instalation review' }
  const { hits } = new LocalIndex([near, exact]).search('instalation', '', [near, exact])
  expect(hits.map((h) => h.id)).toEqual(['b', 'n'])
  expect(hits[0].from).toBe(9)
  expect(hits[1].excerpt).toContain('Installation')
})

it('maps local comment ranges in UTF-16 without guessing between ambiguous replacements', () => {
  const thread: Thread = {
    documentId: 'n',
    id: 't',
    messages: [],
    baseRevision: 1,
    updatedAt: edit.editedAt,
    from: 3,
    to: 7,
    quote: 'word',
    visible: 'word',
    prefix: '',
    suffix: '',
    status: 'open',
  }
  expect(mapThreads([thread], 'a\r\nword', '🖊a\r\nword')[0]).toMatchObject({
    from: 5,
    to: 9,
    status: 'open',
  })
  expect(mapThreads([thread], 'a\r\nword', 'a\r\nother')[0]).toMatchObject({
    status: 'detached',
    quote: 'word',
  })
  expect(mapThreads([{ ...thread, status: 'resolved' }], 'a\r\nword', 'removed')[0].status).toBe('resolved')
  expect(mapThreads([{ ...thread, from: 1, to: 5 }], 'missing', 'word or word')[0].status).toBe(
    'detached',
  )
})

it('projects only the original trash group when a folder path is reused', () => {
  const folder: Entry = { ...entry, id: 'folder', kind: 'folder', path: 'Projects' }
  const note = { ...entry, path: 'Projects/A.md' }
  const separate = { ...note, id: 'other', path: 'Projects/B.md', deleted: true, trashGroup: 'earlier' }
  const trash = { ...edit, entityId: folder.id, kind: 'trash' as const, deviceSequence: 1, text: undefined }
  const deleted = project({ entries: [folder, note, separate], pending: [trash] })
  expect(deleted[1]).toMatchObject({ deleted: true, trashGroup: trash.opId })
  const replacement = { ...note, id: 'new' }
  const again = project({ entries: [...deleted, replacement], pending: [{ ...trash, opId: 'repeat' }] })
  expect(again[3]).toEqual(replacement)
  const restored = project({ entries: again, pending: [{ ...trash, opId: 'back', kind: 'restore' }] })
  expect(restored[1]).toMatchObject({ deleted: false, trashGroup: undefined })
  expect(restored[2]).toEqual(separate)
  expect(restored[3]).toEqual(replacement)
  const moved = project({ entries: restored, pending: [{ ...trash, kind: 'move', path: 'Plans' }] })
  expect(moved[2]).toEqual(separate)
})

it('waits for the server to identify descendants of a legacy tombstone', () => {
  const folder: Entry = { ...entry, id: 'folder', kind: 'folder', path: 'Old', deleted: true }
  const child = { ...entry, path: 'Old/A.md', deleted: true }
  const pending = [{ ...edit, kind: 'restore' as const, entityId: folder.id, deviceSequence: 2 }]
  const restored = project({ entries: [folder, child], pending })
  expect(restored[0].deleted).toBe(false)
  expect(restored[1]).toEqual(child)
})
