import 'fake-indexeddb/auto'
import { forceCloseDatabase } from 'fake-indexeddb'
import { expect, it, vi } from 'vitest'
import type { Entry, Thread } from '../api'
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

it('stores a change once, however often it comes', async () => {
  const s = session('twice')
  const a = new Repository(),
    b = new Repository()
  await Promise.all([a.start(s), b.start(s)])
  await a.accept(-1, head, [base], [])
  const [first, again] = await Promise.all([a.append(edit), b.append(edit)])
  expect(again).toEqual(first)
  expect((await a.snapshot()).pending).toEqual([first])
  await a.accept(1, { ...head, cursor: 2 }, [], [first])
  expect(await b.append(edit)).toMatchObject(edit)
  expect((await a.snapshot()).pending).toEqual([])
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

it.each([true, false])(
  'keeps one unsent edit of a note, on what the first built on (trusted: %s)',
  async (trusted) => {
    const s = session(`edits-${trusted}`, trusted)
    const repo = new Repository()
    await repo.start(s)
    const next = (opId: string, before: Queued) => {
      const { baseRevision } = before
      const draft = { ...edit, opId, text: opId, baseRevision, baseText: undefined, parentOpId: before.opId }
      return repo.append(draft, undefined, before)
    }
    const first = await repo.append(edit)
    const second = await next('op-2', first)
    const third = await next('op-3', second)
    expect((await repo.snapshot()).pending).toEqual([third])
    expect(third).toMatchObject({ text: 'op-3', baseRevision: 1, baseText: 'start' })
    expect(third.parentOpId).toBeUndefined()

    // The server may have it from now on.
    expect(await repo.claim([first, third])).toEqual(new Set(['op-3']))
    const fourth = await next('op-4', third)
    const fifth = await next('op-5', fourth)
    expect((await repo.snapshot()).pending).toEqual([third, fifth])
    expect(fifth.parentOpId).toBe('op-3')

    // A comment builds on the text that it is about.
    const comment = await repo.append({ ...edit, kind: 'thread', opId: 'comment', parentOpId: 'op-5' })
    const sixth = await next('op-6', fifth)
    expect((await repo.snapshot()).pending).toEqual([third, fifth, comment, sixth])
  },
)

it('keeps what the assistant wrote apart from what the owner did, also in another tab', async () => {
  const s = session('authors')
  const a = new Repository(),
    b = new Repository()
  await Promise.all([a.start(s), b.start(s)])
  const write = (repo: Repository, opId: string, before: Queued, assisted?: boolean) =>
    repo.append({ ...edit, opId, parentOpId: before.opId, baseText: undefined, assisted }, undefined, before)
  const own = await a.append(edit)
  const first = await write(a, 'ai-1', own, true)
  const second = await write(b, 'ai-2', first, true)
  const later = await write(b, 'own-2', second)
  expect((await a.snapshot()).pending).toEqual([own, second, later])
  expect(later.assisted).toBeUndefined()
  // This tab doesn't know that the other one replaced the edit. Its text has the words too.
  const late = await write(a, 'own-3', first)
  expect(late).toMatchObject({ parentOpId: own.opId, assisted: true })
})

// A link in its text can be from before the device heard of a renamed file.
it.each([true, false])(
  'keeps what the owner saw at the first of many edits (trusted: %s)',
  async (trusted) => {
    const repo = new Repository()
    await repo.start(session('seen', trusted))
    const first = await repo.append({ ...edit, seen: 5 })
    const draft = { ...edit, parentOpId: first.opId, baseText: undefined }
    const second = await repo.append({ ...draft, opId: 'op-2', seen: 9 }, undefined, first)
    expect(second).toMatchObject({ opId: 'op-2', seen: 5 })
    // This tab doesn't know that the edit before was replaced.
    expect(await repo.append({ ...draft, opId: 'op-3', seen: 9 }, undefined, first)).toMatchObject({
      seen: 5,
    })
    expect(await repo.append({ ...draft, opId: 'op-4', parentOpId: undefined, seen: 9 })).toMatchObject({
      seen: 9,
    })
  },
)

it('does not touch an edit that an older version of the app has queued', async () => {
  const s = session('older')
  const repo = new Repository()
  await repo.start(s)
  const first = await repo.append(edit)
  await putPrivate(s, 'edits', undefined)
  const next = { ...edit, opId: 'op-2', parentOpId: first.opId, baseText: undefined }
  const second = await repo.append(next, undefined, first)
  expect((await repo.snapshot()).pending).toEqual([first, second])
  expect(second.parentOpId).toBe(first.opId)
})

it('never builds on an edit that another tab has replaced', async () => {
  const s = session('replaced')
  const a = new Repository(),
    b = new Repository()
  await Promise.all([a.start(s), b.start(s)])
  const first = await a.append(edit)
  const next = { ...edit, parentOpId: first.opId, baseText: undefined }
  const second = await b.append({ ...next, opId: 'second' }, undefined, first)
  const third = await b.append({ ...next, opId: 'third', text: 'now one' }, undefined, second)
  const passage = { quote: 'one', prefix: '', suffix: '', from: 0, to: 3 }
  const thread = { ...passage, id: 't', documentId: 'n', status: 'open', messages: [] } as unknown as Thread
  const about = { ...next, kind: 'thread' as const, text: undefined, baseText: 'one', thread }

  const comment = await a.append({ ...about, opId: 'comment' })
  expect(comment).toMatchObject({ parentOpId: 'third', baseRevision: 1, baseText: 'now one' })
  expect(comment.thread).toMatchObject({ from: 4, to: 7, status: 'open' })
  const mine = await a.append({ ...next, opId: 'mine' }, undefined, first)
  expect(mine).toMatchObject({ parentOpId: undefined, baseRevision: 1 })

  // The server has the text already, but this tab doesn't know.
  await b.accept(-1, head, [base], [third])
  const late = await a.append({ ...about, opId: 'late' })
  expect(late).toMatchObject({ parentOpId: 'third', baseText: undefined })
})

it('never builds on a version of a file that another tab has replaced', async () => {
  const s = session('replaced-file')
  const a = new Repository(),
    b = new Repository()
  await Promise.all([a.start(s), b.start(s)])
  const version = (opId: string, parentOpId?: string) => ({
    ...edit,
    opId,
    entityId: 'img',
    kind: 'asset' as const,
    path: 'a.excalidraw',
    parentOpId,
    file: { hash: `#${opId}`, size: 1 },
  })
  const first = await a.append(version('one'), new Blob(['1']))
  // The other tab shows the first version, and its owner goes on from there.
  const second = await a.append(version('two', 'one'), new Blob(['2']), first)
  const theirs = await b.append(version('theirs', 'one'), new Blob(['3']))
  expect((await a.snapshot()).pending).toEqual([second, theirs])
  // The server never hears of the first one, and would reject whatever builds on it.
  expect(theirs).toMatchObject({ parentOpId: undefined, baseRevision: 1 })
})

it.each([true, false])(
  'gives a new upload that stays here the hash that the server has for it (trusted device: %s)',
  async (trusted) => {
    const repo = new Repository()
    await repo.start(session(`uploaded-${trusted}`, trusted))
    await repo.configure([''])
    const upload = (id: string) =>
      repo.append(
        { ...edit, opId: `up-${id}`, entityId: id, kind: 'asset', path: `${id}.png` },
        new Blob([id]),
      )
    const stored = (id: string, revision: number): Entry => ({
      ...entry,
      id,
      kind: 'asset',
      path: `${id}.png`,
      hash: `#${id}`,
      revision,
    })
    const sent = [await upload('mine'), await upload('changed')]
    // Another device has changed the second one since: these bytes are not what the file has now.
    await repo.accept(-1, { ...head, entries: [stored('mine', 1), stored('changed', 2)] }, [], sent)
    expect(await repo.blob('mine')).toMatchObject({ hash: '#mine' })
    expect(await (await repo.blob('mine'))?.blob.text()).toBe('mine')
    expect(await repo.blob('changed')).toBeUndefined()
  },
)

it.each([true, false])(
  'leaves a draft alone that was saved as a new note while it was sent (trusted device: %s)',
  async (trusted) => {
    const repo = new Repository()
    await repo.start(session(`recovered-${trusted}`, trusted))
    await repo.accept(-1, head, [base], [])
    const sent = await repo.append(edit)
    const gone = { ...head, blocked: [{ id: 'n', path: 'A.md', purged: true }] }
    await repo.accept(1, gone, [], [])
    await repo.recover('n', 'new', 'A (recovered).md')
    // A pass that began before that still holds the edit, and takes what it can no longer claim as done.
    expect((await repo.claim([sent])).size).toBe(0)
    await repo.accept(1, { ...head, entries: [] }, [], [sent])
    expect((await repo.snapshot()).pending).toMatchObject([{ kind: 'create', entityId: 'new', text: 'one' }])
  },
)
