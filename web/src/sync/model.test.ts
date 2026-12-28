import { expect, it } from 'vitest'
import type { Entry, Operation, Thread } from '../api'
import { keepSame, mapThreads, project, rebaseDraft, refresh, sameContent, type View } from './model'
import type { Queued } from './storage'
import { base, edit, entry } from './testing'

it('maps typing over disjoint accepted changes but leaves overlapping edits for server arbitration', () => {
  const submitted = 'Threshold 70%\\r\\nReviewer: Pat'
  const accepted = 'New threshold 75%\\r\\nReviewer: Pat'
  expect(rebaseDraft(submitted, 'Threshold 70%\\r\\nReviewer: Sam', accepted)).toBe(
    'New threshold 75%\\r\\nReviewer: Sam',
  )
  expect(rebaseDraft(submitted, 'Threshold 72%\\r\\nReviewer: Pat', accepted)).toBeUndefined()
  expect(rebaseDraft('xy', 'x1y', 'x2y')).toBeUndefined()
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
  expect(mapThreads([{ ...thread, from: 1, to: 5 }], 'missing', 'word or word')[0].status).toBe('detached')
})

it('never moves a comment to another copy of the words it was about', () => {
  const before = 'one word, two word'
  const thread = { from: 4, to: 8, quote: 'word', prefix: '', suffix: '', status: 'open' } as Thread
  const [edited] = mapThreads([thread], before, 'one term, two word')
  expect(edited.status).toBe('detached')
  // The passage itself can go somewhere else.
  const [moved] = mapThreads([{ ...thread, to: 9, quote: 'word,' }], before, 'one, two word word, three')
  expect(moved).toMatchObject({ status: 'open', from: 14 })
})

it('treats an upload and its first stored revision as the same content', () => {
  const upload = {
    ...edit,
    kind: 'asset',
    entityId: 'p',
    path: 'a.png',
    fileKind: 'asset',
    deviceSequence: 1,
  } as const
  const [, pending] = project({ entries: [entry], pending: [upload] })
  const stored: Entry = { ...pending, revision: 1, hash: 'b', size: 9 }
  expect(sameContent(pending, stored)).toBe(true)
  expect(sameContent(stored, pending)).toBe(true)
  expect(sameContent(stored, { ...stored, revision: 4 })).toBe(true)
  // Someone replaced the file before this device heard back.
  expect(sameContent(pending, { ...stored, revision: 2 })).toBe(false)
  expect(sameContent(stored, { ...stored, hash: 'c', revision: 2 })).toBe(false)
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

it('never goes back to an older version of a note that is already loaded', () => {
  const view: View = { ...base, revision: 3, text: 'three' }
  const now = { ...entry, revision: 3, path: 'Moved.md' }
  expect(refresh(view, now, { ...base, text: 'one' }, [])).toEqual({ ...view, path: 'Moved.md' })
  expect(refresh(view, now, { ...base, revision: 4, text: 'four' }, []).text).toBe('four')
  expect(refresh(view, now, undefined, [{ ...edit, text: 'typed', deviceSequence: 1 }]).text).toBe('typed')
})

it('does not know how large a picture is that it has not sent yet', () => {
  const picture: Entry = { ...entry, kind: 'asset', path: 'a.png', width: 30, height: 20 }
  const change = (file?: Queued['file']): Queued => ({
    ...edit,
    deviceSequence: 1,
    kind: 'asset',
    text: undefined,
    file,
  })
  const show = (pending: Queued) => project({ entries: [picture], pending: [pending] })[0]
  const file = { hash: 'other', size: 5 }
  expect(show(change(file))).toMatchObject({ hash: 'other', size: 5, width: undefined, height: undefined })
  const moved: Queued = { ...change(), kind: 'move', path: 'b.png' }
  expect(show(moved)).toMatchObject({ path: 'b.png', hash: entry.hash, width: 30, height: 20 })
})

it('dates what is not sent yet by the clock of the server', () => {
  const folder: Entry = { ...entry, id: 'f', kind: 'folder', path: 'Trips' }
  const inside: Entry = { ...entry, id: 'i', path: 'Trips/Alps.md' }
  const entries = [entry, folder, inside]
  const at = (hour: number) => ({ editedAt: `2026-01-01T0${hour}:00:00.000Z`, deviceSequence: hour })
  const show = (...pending: Operation[]) =>
    Object.fromEntries(project({ entries, pending }).map((e) => [e.id, [e.editedAt, e.deletedAt]]))
  const old = entry.editedAt

  const typed: Operation = { ...edit, ...at(2), clockOffsetMs: 60_000 }
  expect(show(typed).n).toEqual(['2026-01-01T02:01:00.000Z', undefined])
  // Another device can have changed the note since.
  expect(project({ entries: [{ ...entry, editedAt: '2026-02-01T00:00:00Z' }], pending: [typed] })).toEqual([
    expect.objectContaining({ editedAt: '2026-02-01T00:00:00Z' }),
  ])

  const change = { ...edit, text: undefined, baseText: undefined }
  expect(show({ ...change, ...at(3), kind: 'move', path: 'B.md' }).n).toEqual([old, undefined])
  const trash: Operation = { ...change, ...at(4), kind: 'trash', entityId: 'f' }
  expect(show(trash)).toEqual({
    n: [old, undefined],
    f: [old, '2026-01-01T04:00:00.000Z'],
    i: [old, '2026-01-01T04:00:00.000Z'],
  })
  const restore: Operation = { ...change, ...at(5), kind: 'restore', entityId: 'f' }
  expect(show(trash, restore)).toEqual({ n: [old, undefined], f: [old, undefined], i: [old, undefined] })
  const back: Operation = { ...change, ...at(6), kind: 'restore', restoreRevision: 1, text: 'before' }
  expect(show(back).n).toEqual(['2026-01-01T06:00:00.000Z', undefined])
})

it('keeps the object of every entry that did not change', () => {
  const other: Entry = { ...entry, id: 'o', path: 'B.md' }
  const before = [entry, other]
  const again = () => before.map((one) => ({ ...one }))
  expect(keepSame(before, again())).toBe(before)
  // A change that waits to be sent writes "not deleted" in full.
  expect(keepSame(before, [{ ...entry, deleted: false, trashGroup: undefined }, other])).toBe(before)

  const saved = keepSame(before, [{ ...entry, revision: 2 }, { ...other }])
  expect(saved).toEqual([{ ...entry, revision: 2 }, other])
  expect(saved[1]).toBe(other)
  expect(keepSame(before, [entry])).toEqual([entry])
  expect(keepSame(before, again().reverse())).toEqual([other, entry])
  expect(keepSame(before, [{ ...entry, deleted: true }, other])[0].deleted).toBe(true)
  expect(keepSame([{ ...entry, deleted: true }], [entry])[0].deleted).toBeUndefined()
})
