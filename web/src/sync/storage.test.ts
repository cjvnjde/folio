import 'fake-indexeddb/auto'
import { forceCloseDatabase } from 'fake-indexeddb'
import { expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import { overlay } from './model'
import { getPrivate, putPrivate, Repository, type Queued } from './storage'
import { base, edit, entry, head, session } from './testing'

it('keeps saving after the browser drops the database connection', async () => {
  const s = session('dropped')
  const repo = new Repository()
  await repo.start(s)
  await repo.append(edit)
  await putPrivate(s, 'chat', 'kept')
  // iOS does this to a page in the background, which only gets an event.
  const transactions = vi.spyOn(IDBDatabase.prototype, 'transaction')
  await repo.snapshot()
  const [connection] = transactions.mock.contexts
  transactions.mockRestore()
  forceCloseDatabase(connection as never)
  await repo.append({ ...edit, opId: 'op-2' })
  expect((await repo.snapshot()).pending.map((op) => op.opId)).toEqual(['op-1', 'op-2'])
  expect(await getPrivate(s, 'chat')).toBe('kept')
})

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

it('keeps each version of a file until its own receipt, and one that something builds on', async () => {
  const repo = new Repository()
  await repo.start(session('versions'))
  const asset: Entry = { ...entry, id: 'img', kind: 'asset', path: 'pics/a.excalidraw' }
  const version = (text: string, parentOpId?: string) => ({
    draft: {
      ...edit,
      opId: text,
      entityId: asset.id,
      kind: 'asset' as const,
      path: asset.path,
      parentOpId,
      file: { hash: `#${text}`, size: text.length },
    },
    blob: new Blob([text]),
  })
  const add = ({ draft, blob }: ReturnType<typeof version>, before?: Queued) =>
    repo.append(draft, blob, before)
  const text = async (key: string) => (await repo.blob(key))?.blob.text()
  await repo.configure(['pics'])
  await repo.accept(-1, { ...head, entries: [asset] }, [], [])
  await repo.pin(asset, new Blob(['old']))

  const first = await add(version('one'))
  const move = await repo.append({
    ...edit,
    opId: 'move',
    entityId: asset.id,
    kind: 'move',
    parentOpId: 'one',
  })
  const second = await add(version('two', 'one'), first)
  const third = await add(version('three', 'two'), second)
  expect((await repo.snapshot()).pending).toEqual([first, move, third])
  expect(third.parentOpId).toBe('one')
  await repo.configure(['pics'])
  expect(await Promise.all(['img', 'one', 'two', 'three'].map(text))).toEqual([
    'old',
    'one',
    undefined,
    'three',
  ])

  // The server has the first one as it is, so it needs no download.
  await repo.accept(1, { ...head, cursor: 2, entries: [{ ...asset, hash: '#one' }] }, [], [first, move])
  expect(await Promise.all(['img', 'one', 'three'].map(text))).toEqual(['one', undefined, 'three'])
  // It merged the next one with another change.
  await repo.accept(2, { ...head, cursor: 3, entries: [{ ...asset, hash: 'merged' }] }, [], [third])
  expect(await Promise.all(['img', 'three'].map(text))).toEqual(['one', undefined])
  expect((await repo.blob('img'))?.hash).toBe('#one')
})
