import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { fetchAsset, type Document, type Entry, type Operation } from '../api'
import type { Session } from '../session/session'
import { forgetState } from './appState'
import { forgetSizes } from './blockSizes'
import { forgetFolds } from './folds'
import { mapThreads } from './model'

/** An operation in the queue, with what only this device knows about it. */
export interface Queued extends Operation {
  /** The new content of an attachment that was there before. */
  file?: { hash: string; size: number; sent?: boolean }
}
export type Draft = Omit<Queued, 'deviceSequence'>
export interface Catalog {
  entries: Entry[]
  cursor: number
  offset: number
  /** What the server rejects, and why if it says so. */
  blocked?: { id: string; path: string; purged?: boolean; reason?: string }[]
}
export interface Snapshot extends Catalog {
  pending: Queued[]
  pins?: string[]
}
interface Attachment {
  hash: string
  blob: Blob
}
interface Schema extends DBSchema {
  catalog: { key: string; value: Catalog }
  pins: { key: string; value: string[] }
  documents: { key: string; value: Document }
  outbox: { key: number; value: Draft & { deviceSequence?: number } }
  blobs: { key: string; value: Attachment }
  private: { key: string; value: unknown }
}

// How the blocks and sections of notes look, and how the notes were left, goes with them.
function forgetLooks(gone: { id: string }[]) {
  const ids = gone.map(({ id }) => id)
  forgetSizes(ids)
  forgetFolds(ids)
  forgetState(ids)
}

export function namespace(session: Session) {
  return `folio:${encodeURIComponent(session.ownerId)}:${encodeURIComponent(session.vaultId)}`
}
const connections = new Map<string, Promise<IDBPDatabase<Schema>>>()
function connect(session: Session) {
  if (!session.trusted) throw new Error('Private storage requires a trusted device')
  const name = namespace(session)
  const existing = connections.get(name)
  if (existing) return existing
  const connection = openDB<Schema>(name, 1, {
    upgrade(db) {
      for (const store of ['catalog', 'pins', 'documents', 'blobs', 'private'] as const)
        db.createObjectStore(store)
      // A queued edit *is* its draft. Never advance a separate latest-draft pointer
      // that could be deleted by an acknowledgement for its predecessor.
      db.createObjectStore('outbox', { keyPath: 'deviceSequence', autoIncrement: true })
    },
    blocking() {
      connections.delete(name)
      void connection.then((db) => db.close())
    },
    terminated() {
      connections.delete(name)
    },
  })
  connections.set(name, connection)
  void connection.catch(() => connections.delete(name))
  return connection
}

/** What is kept about a single note, under "<name>:<note ID>". It goes when the note is deleted for good. */
export const notePrivates = ['drafts', 'chat'] as const
export type NotePrivate = (typeof notePrivates)[number]

export async function getPrivate<T>(session: Session, key: string): Promise<T | undefined> {
  return (await connect(session)).get('private', key) as Promise<T | undefined>
}
export async function putPrivate(session: Session, key: string, value: unknown) {
  const db = await connect(session)
  if (value === undefined) await db.delete('private', key)
  else await db.put('private', value, key)
}
/** Changes what is stored in one step, so that no other tab can write in between. */
export async function changePrivate<T>(session: Session, key: string, change: (stored?: T) => T) {
  const tx = (await connect(session)).transaction('private', 'readwrite')
  await tx.store.put(change((await tx.store.get(key)) as T | undefined), key)
  await tx.done
}

const startingWith = (prefix: string) => IDBKeyRange.bound(prefix, prefix + '\uffff')

/** Everything whose key starts like this, in the order of the keys. */
export async function listPrivate<T>(session: Session, prefix: string) {
  return (await connect(session)).getAll('private', startingWith(prefix)) as Promise<T[]>
}
export async function dropPrivate(session: Session, prefix: string) {
  await (await connect(session)).delete('private', startingWith(prefix))
}

// Whether a change only says where an item belongs, and holds nothing that the owner wrote.
const wordless = ({ kind, text }: Operation) =>
  kind === 'move' || kind === 'trash' || (kind === 'restore' && text === undefined)

/** Whether the changes to a note that is gone for good can become a new note. */
export function recoverable(chain: Operation[]) {
  const [first, ...rest] = chain.filter((op) => !wordless(op))
  return first?.text !== undefined && rest.every((op) => op.kind === 'thread' || op.text !== undefined)
}

// Whether an attachment has to stay on the device; '' is the whole vault.
function pinned(entry: Entry, folders: string[]) {
  return (
    !entry.deleted &&
    entry.kind === 'asset' &&
    folders.some((folder) => !folder || entry.path.startsWith(folder + '/'))
  )
}

/**
 * Where the bytes of a queued attachment are. Those of a new one are under its own ID,
 * as after a download. A later version has a place of its own, so that neither a
 * receipt for an earlier one nor a download can take it away.
 */
export const bytesKey = (op: Draft) => (op.file ? op.opId : op.entityId)

/** What a change says about the files that the owner saw when they made it. Nothing before the first sync. */
export const seen = ({ cursor }: Catalog) => (cursor > 0 ? cursor : undefined)

// What a change builds on. Its paths mean the files as they were when the first of the edits
// that it stands for was made.
type Start = Pick<Draft, 'baseRevision' | 'parentOpId' | 'baseText' | 'seen'>
const start = ({ baseRevision, parentOpId, baseText, seen }: Draft): Start => ({
  baseRevision,
  parentOpId,
  baseText,
  seen,
})

/** What only this device knows about changes to notes and files. It is no part of the operations. */
interface Edits {
  /** The queued edits that were never sent. An older version of the app doesn't list its own. */
  unsent: string[]
  /** The last edits and versions of files whose place a later one took, with what they built on. */
  replaced: { opId: string; by: string; on: Start; assisted?: boolean }[]
  /** The last edits and versions that were stored, also those that are gone since. */
  stored?: string[]
}
const noEdits = (): Edits => ({ unsent: [], replaced: [] })

// Whether a later change can take the place of a queued edit or version of a file. The
// server may know that one from the moment it was sent, and then its ID and content
// have to stay what they were. What the assistant wrote stays apart from what the owner
// did, or the server would take it for theirs.
function replaceable({ opId }: Draft, by: Draft, queue: Draft[], { unsent }: Edits) {
  const stored = queue.find((op) => op.opId === opId)
  if (!!stored?.assisted !== !!by.assisted) return false
  const unseen = stored?.kind === 'edit' ? unsent.includes(opId) : stored?.file && !stored.file.sent
  return !!unseen && !queue.some((op) => op.parentOpId === opId)
}

// Another tab can have replaced the edit or version of a file that a change builds on. The
// server will never hear of that one, and rejects what names it. Another edit or version
// then builds on what came before both, so that they merge. A comment goes to the text
// that is there now.
function onto(draft: Draft, queue: Draft[], { replaced }: Edits): Draft {
  let lost = replaced.find(({ opId }) => opId === draft.parentOpId)
  if (!lost) return draft
  if (draft.kind !== 'thread')
    return { ...draft, ...lost.on, assisted: draft.assisted || lost.assisted || undefined }
  let parentOpId = lost.by
  while ((lost = replaced.find(({ opId }) => opId === parentOpId))) parentOpId = lost.by
  const edit = queue.find(({ opId }) => opId === parentOpId)
  const thread = { ...draft, parentOpId, baseText: edit?.text }
  if (edit?.text === undefined || !draft.thread || draft.baseText === undefined) return thread
  const [moved] = mapThreads([draft.thread], draft.baseText, edit.text)
  return { ...thread, baseRevision: edit.baseRevision, thread: moved }
}

// Finds the place of a change in the queue: that of the one `before` it, or the end.
function place(draft: Draft, before: Queued | undefined, queue: Draft[], edits: Edits) {
  const old = before && replaceable(before, draft, queue, edits) ? before : undefined
  const op = old ? { ...draft, ...start(old) } : onto(draft, queue, edits)
  const { baseRevision, parentOpId, seen, assisted } = op
  const next: Edits = {
    // A version of a file has its own mark for this, see `claim`.
    unsent:
      op.kind === 'edit' ? [...edits.unsent.filter((opId) => opId !== old?.opId), op.opId] : edits.unsent,
    replaced: old
      ? [
          ...edits.replaced.slice(-49),
          { opId: old.opId, by: op.opId, on: { baseRevision, parentOpId, seen }, assisted },
        ]
      : edits.replaced,
    stored: op.kind === 'edit' || op.file ? [...(edits.stored ?? []).slice(-49), op.opId] : edits.stored,
  }
  return { op, old, edits: next }
}

const empty = (): Catalog => ({ entries: [], cursor: -1, offset: 0 })

// A shared browser uses only this instance's maps. IndexedDB is never opened.
export class Repository {
  private trusted?: Session
  private catalog = empty()
  private pins?: string[]
  private sequence = 0
  private queue = new Map<number, Queued>()
  private docs = new Map<string, Document>()
  private blobs = new Map<string, Attachment>()
  private edits = noEdits()
  private downloads = new Map<string, Promise<Blob>>()

  async start(session: Session) {
    this.trusted = session.trusted ? session : undefined
    return this.snapshot()
  }
  // Ask for the connection every time. The browser can drop one at any moment,
  // and iOS does so to pages in the background. connect() then opens another.
  private async database() {
    return this.trusted && connect(this.trusted)
  }

  /**
   * Ends once the storage has answered. Safari on a phone lets a page in the background
   * run on, but after some seconds its requests here wait until somebody looks at it.
   */
  async answers() {
    const db = await this.database()
    await db?.getKey('pins', 'folders')
  }

  async snapshot(): Promise<Snapshot> {
    const db = await this.database()
    if (!db) return { ...this.catalog, pins: this.pins, pending: [...this.queue.values()] }
    const tx = db.transaction(['catalog', 'pins', 'outbox'])
    const [catalog, pins, pending] = await Promise.all([
      tx.objectStore('catalog').get('head'),
      tx.objectStore('pins').get('folders'),
      tx.objectStore('outbox').getAll(),
      tx.done,
    ])
    return { ...(catalog ?? empty()), pins, pending: pending as Queued[] }
  }

  /**
   * Puts a change into the queue. The next edit of a note or version of a file takes the
   * place of the one `before` it as long as nobody else has seen that. Every one that is
   * sent stays in the history, and hours of work without a connection would otherwise
   * leave hundreds of copies. An edit or version of a file that was stored already, by an
   * attempt that seemed to fail or by the page before this one, is not stored again.
   */
  async append(draft: Draft, blob?: Blob, before?: Queued): Promise<Queued> {
    const attachment = blob && { hash: draft.file?.hash ?? '', blob }
    const db = await this.database()
    if (!db) {
      const { op, old, edits } = place(draft, before, [...this.queue.values()], this.edits)
      const queued = { ...op, deviceSequence: ++this.sequence }
      this.edits = edits
      if (old) {
        this.queue.delete(old.deviceSequence)
        if (old.file) this.blobs.delete(bytesKey(old))
      }
      if (attachment) this.blobs.set(bytesKey(queued), attachment)
      this.queue.set(queued.deviceSequence, queued)
      return queued
    }
    // Allocate the sequence, save bytes, and publish the draft in one transaction
    // even if two windows save at the same instant or the final write hits quota.
    const tx = db.transaction(['outbox', 'blobs', 'private'], 'readwrite', { durability: 'strict' })
    const outbox = tx.objectStore('outbox'),
      blobs = tx.objectStore('blobs'),
      known = tx.objectStore('private')
    const [queue, stored] = await Promise.all([
      before || draft.kind === 'thread' ? outbox.getAll() : [],
      known.get('edits') as Promise<Edits | undefined>,
    ])
    if (stored?.stored?.includes(draft.opId)) {
      const same = (await outbox.getAll()).find(({ opId }) => opId === draft.opId)
      await tx.done
      // One that the server has by now is in no place of the queue.
      return { ...draft, deviceSequence: 0, ...same }
    }
    const { op, old, edits } = place(draft, before, queue, stored ?? noEdits())
    const [deviceSequence] = await Promise.all([
      outbox.add(op),
      attachment && blobs.put(attachment, bytesKey(op)),
      (op.kind === 'edit' || op.file) && known.put(edits, 'edits'),
      old && outbox.delete(old.deviceSequence),
      old?.file && blobs.delete(bytesKey(old)),
      tx.done,
    ])
    return { ...op, deviceSequence }
  }

  /**
   * Call it before edits of notes or new versions of files go to the server. From then on
   * nothing takes their place in the queue. Returns the IDs of those that are still there.
   */
  async claim(ops: Queued[]) {
    const db = await this.database()
    const tx = db?.transaction(['outbox', 'private'], 'readwrite', { durability: 'strict' })
    const outbox = tx?.objectStore('outbox')
    const left = new Set<string>()
    for (const { opId, deviceSequence } of ops) {
      const stored = outbox ? await outbox.get(deviceSequence) : this.queue.get(deviceSequence)
      if (stored?.opId !== opId) continue
      left.add(opId)
      if (!stored.file) continue
      const sent = { ...stored, deviceSequence, file: { ...stored.file, sent: true } }
      if (outbox) await outbox.put(sent)
      else this.queue.set(deviceSequence, sent)
    }
    const claimed = (edits: Edits) => ({ ...edits, unsent: edits.unsent.filter((opId) => !left.has(opId)) })
    if (tx) {
      const known = tx.objectStore('private')
      const edits = (await known.get('edits')) as Edits | undefined
      if (edits) await known.put(claimed(edits), 'edits')
      await tx.done
    } else this.edits = claimed(this.edits)
    return left
  }

  // A retired ID can never be accepted again. Re-key the queued snapshots
  // in place so an attachment or unrelated edit cannot jump the queue. Keep
  // the original draft until the entire replacement transaction commits. Where the
  // old note was moved, or whether it was in the trash, doesn't matter to the new one.
  async recover(oldId: string, id: string, path: string) {
    function replace(catalog: Catalog | undefined, queue: Operation[]) {
      const chain = queue.filter((op) => op.entityId === oldId)
      if (!catalog?.blocked?.some((b) => b.id === oldId && b.purged) || !recoverable(chain))
        throw new Error('Pending work changed. Refresh before recovering this note.')
      let parent: string | undefined
      const words = chain.filter((op) => !wordless(op))
      const ops = words.map((op, index): Operation => {
        const opId = crypto.randomUUID()
        const next: Operation = {
          ...op,
          entityId: id,
          opId,
          path,
          baseRevision: 0,
          parentOpId: parent,
          kind: index === 0 ? 'create' : op.kind === 'thread' ? 'thread' : 'edit',
          fileKind: index === 0 ? 'note' : undefined,
          restoreRevision: undefined,
          baseText: undefined,
          thread: op.thread ? { ...op.thread, documentId: id, baseRevision: 0 } : undefined,
        }
        if (op.kind !== 'thread') parent = opId
        return next
      })
      const head = {
        ...catalog,
        entries: catalog.entries.filter((e) => e.id !== oldId),
        blocked: catalog.blocked.filter((b) => b.id !== oldId),
      }
      return { ops, dropped: chain.filter(wordless), head }
    }
    const db = await this.database()
    if (!db) {
      const { ops, dropped, head } = replace(this.catalog, [...this.queue.values()])
      this.catalog = head
      for (const op of dropped) this.queue.delete(op.deviceSequence)
      for (const op of ops) this.queue.set(op.deviceSequence, op)
      this.docs.delete(oldId)
      return
    }
    const tx = db.transaction(['catalog', 'outbox', 'documents'], 'readwrite', { durability: 'strict' })
    const outbox = tx.objectStore('outbox')
    const [catalog, queue] = await Promise.all([tx.objectStore('catalog').get('head'), outbox.getAll()])
    const { ops, dropped, head } = replace(catalog, queue as Operation[])
    await Promise.all([
      tx.objectStore('catalog').put(head, 'head'),
      tx.objectStore('documents').delete(oldId),
      ...dropped.map((op) => outbox.delete(op.deviceSequence)),
      ...ops.map((op) => outbox.put(op)),
      tx.done,
    ])
  }

  async document(id: string) {
    const db = await this.database()
    return db ? db.get('documents', id) : this.docs.get(id)
  }
  async cachedIds() {
    const db = await this.database()
    return db ? db.getAllKeys('documents') : [...this.docs.keys()]
  }
  async allDocuments() {
    const db = await this.database()
    return db ? db.getAll('documents') : [...this.docs.values()]
  }
  // A slow download never replaces what an exchange has stored since.
  async cache(doc: Document) {
    const newer = (stored?: Document) => !!stored && stored.revision > doc.revision
    const db = await this.database()
    if (!db) {
      if (!newer(this.docs.get(doc.id))) this.docs.set(doc.id, doc)
      return
    }
    const tx = db.transaction('documents', 'readwrite')
    if (!newer(await tx.store.get(doc.id))) await tx.store.put(doc, doc.id)
    await tx.done
  }
  async blob(id: string) {
    const db = await this.database()
    return db ? db.get('blobs', id) : this.blobs.get(id)
  }
  // The editor and the offline download can request the same image concurrently.
  download(entry: Entry, signal: AbortSignal) {
    const key = `${entry.id}:${entry.hash}`
    let pending = this.downloads.get(key)
    if (!pending) {
      pending = fetchAsset(entry, signal).finally(() => this.downloads.delete(key))
      this.downloads.set(key, pending)
    }
    return pending
  }
  async pin(entry: Entry, blob: Blob) {
    const data = { hash: entry.hash, blob }
    const db = await this.database()
    if (db) await db.put('blobs', data, entry.id)
    else this.blobs.set(entry.id, data)
  }
  // Keeps the attachments of these folders on the device; '' is the whole vault.
  // With a cursor, only while that is still the last one compared.
  async configure(folders: string[], cursor?: number) {
    const db = await this.database()
    if (!db) {
      this.pins = folders
      return true
    }
    const tx = db.transaction(['catalog', 'pins', 'blobs', 'outbox'], 'readwrite')
    const blobs = tx.objectStore('blobs')
    const [head, ids, pending] = await Promise.all([
      tx.objectStore('catalog').get('head'),
      blobs.getAllKeys(),
      tx.objectStore('outbox').getAll(),
    ])
    if (cursor !== undefined && head?.cursor !== cursor) {
      await tx.done
      return false
    }
    const keep = new Set(pending.filter((op) => op.kind === 'asset').map(bytesKey))
    for (const entry of head?.entries ?? []) if (pinned(entry, folders)) keep.add(entry.id)
    await Promise.all([
      tx.objectStore('pins').put(folders, 'folders'),
      ...ids.filter((id) => !keep.has(id)).map((id) => blobs.delete(id)),
      tx.done,
    ])
    return true
  }

  // Advance only from the catalog actually compared with the server. Web Locks
  // avoid duplicate uploads, but correctness does not depend on lock support:
  // a row leaves the queue only while it still holds the operation that was sent.
  async accept(
    after: number,
    head: Catalog,
    docs: Document[],
    acknowledged: Queued[],
    removed?: Iterable<Entry>,
  ) {
    // A concurrent tab can append after the upload snapshot. Keep its base
    // and file metadata even if a full tree refresh omitted the purged ID.
    const preserve = (pending: Draft[]) => {
      const done = new Set(acknowledged.map((op) => op.opId))
      const needed = new Set(pending.filter((op) => !done.has(op.opId)).map((op) => op.entityId))
      const discard: Entry[] = []
      for (const entry of removed ?? []) {
        if (needed.has(entry.id)) head = { ...head, entries: [...head.entries, entry] }
        else discard.push(entry)
      }
      return discard
    }
    // Whether the server still has the version of a file that this operation made.
    const current = (op: Queued) =>
      head.entries.find((entry) => entry.id === op.entityId && entry.hash === op.file?.hash)
    // The file of a new upload, while the server still has just these bytes: it keeps
    // them unchanged as the first revision. Only there do they get a hash, and bytes
    // without one can't be read and would be downloaded again.
    const first = (op: Queued) =>
      head.entries.find((entry) => entry.id === op.entityId && entry.revision === 1)
    const uploads = acknowledged.filter((op) => op.kind === 'asset' && !op.file)
    const db = await this.database()
    if (!db) {
      if (this.catalog.cursor !== after) return false
      const discard = preserve([...this.queue.values()])
      this.catalog = head
      for (const { id } of discard) {
        this.blobs.delete(id)
        this.docs.delete(id)
      }
      forgetLooks(discard)
      for (const doc of docs) this.docs.set(doc.id, doc)
      for (const op of uploads) {
        const entry = first(op),
          data = this.blobs.get(op.entityId)
        if (entry && data) this.blobs.set(op.entityId, { ...data, hash: entry.hash })
        else this.blobs.delete(op.entityId)
      }
      for (const op of acknowledged) {
        if (this.queue.get(op.deviceSequence)?.opId === op.opId) this.queue.delete(op.deviceSequence)
        const data = op.file && this.blobs.get(op.opId)
        if (!data) continue
        this.blobs.delete(op.opId)
        if (current(op)) this.blobs.set(op.entityId, data)
      }
      return true
    }
    const tx = db.transaction(['catalog', 'documents', 'outbox', 'blobs', 'pins', 'private'], 'readwrite', {
      durability: 'strict',
    })
    const catalog = tx.objectStore('catalog')
    const [previous, folders] = await Promise.all([
      catalog.get('head'),
      tx.objectStore('pins').get('folders'),
    ])
    if ((previous?.cursor ?? -1) !== after) {
      await tx.done
      return false
    }
    const deletions: Promise<unknown>[] = []
    const outbox = tx.objectStore('outbox')
    const discard = preserve(removed ? await outbox.getAll() : [])
    for (const { id, kind } of discard) {
      if (kind === 'asset') deletions.push(tx.objectStore('blobs').delete(id))
      if (kind === 'note') {
        deletions.push(tx.objectStore('documents').delete(id))
        for (const name of notePrivates) deletions.push(tx.objectStore('private').delete(`${name}:${id}`))
      }
    }
    // Retire local upload bytes only together with their durable receipts. What has
    // to stay on the device is kept: it would only be downloaded again.
    const blobs = tx.objectStore('blobs')
    const kept: Promise<unknown>[] = []
    for (const op of uploads) {
      const entry = first(op)
      const data = entry && pinned(entry, folders ?? []) && (await blobs.get(op.entityId))
      kept.push(data ? blobs.put({ ...data, hash: entry.hash }, entry.id) : blobs.delete(op.entityId))
    }
    for (const op of acknowledged) {
      if (!op.file) continue
      const entry = current(op)
      const data = entry && pinned(entry, folders ?? []) && (await blobs.get(op.opId))
      if (data) kept.push(blobs.put(data, entry.id))
      kept.push(blobs.delete(op.opId))
    }
    // Saving a draft as another note gives its row a new operation, which was not sent.
    const queued = await Promise.all(acknowledged.map((op) => outbox.get(op.deviceSequence)))
    const done = acknowledged.filter((op, i) => queued[i]?.opId === op.opId)
    await Promise.all([
      catalog.put(head, 'head'),
      ...kept,
      ...deletions,
      ...docs.map((doc) => tx.objectStore('documents').put(doc, doc.id)),
      ...done.map((op) => outbox.delete(op.deviceSequence)),
      tx.done,
    ])
    forgetLooks(discard)
    return true
  }

  async clear() {
    const warning = 'Another change is pending. Sync before forgetting this device.'
    const db = await this.database()
    if (db) {
      const names = Array.from(db.objectStoreNames)
      const tx = db.transaction(names, 'readwrite', { durability: 'strict' })
      if (await tx.objectStore('outbox').count()) {
        await tx.done
        throw new Error(warning)
      }
      await Promise.all([...names.map((name) => tx.objectStore(name).clear()), tx.done])
    } else {
      if (this.queue.size) throw new Error(warning)
      this.catalog = empty()
      this.docs.clear()
      this.blobs.clear()
      this.edits = noEdits()
      this.pins = undefined
    }
  }
}
