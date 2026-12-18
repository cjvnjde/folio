import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { download, pinned } from './offline'
import type { Document, Entry, Operation, Session } from '../types'

export type Draft = Omit<Operation, 'deviceSequence'>
export interface Catalog {
  entries: Entry[]
  cursor: number
  offset: number
}
export interface Snapshot extends Catalog {
  pending: Operation[]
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

export async function getPrivate<T>(session: Session, key: string): Promise<T | undefined> {
  return (await connect(session)).get('private', key) as Promise<T | undefined>
}
export async function putPrivate(session: Session, key: string, value: unknown) {
  const db = await connect(session)
  if (value === undefined) await db.delete('private', key)
  else await db.put('private', value, key)
}

const empty = (): Catalog => ({ entries: [], cursor: -1, offset: 0 })

// A shared browser uses only this instance's maps. IndexedDB is never opened.
export class Repository {
  private db?: IDBPDatabase<Schema>
  private catalog = empty()
  private pins?: string[]
  private sequence = 0
  private queue = new Map<number, Operation>()
  private docs = new Map<string, Document>()
  private blobs = new Map<string, Attachment>()
  private downloads = new Map<string, Promise<Blob>>()

  async start(session: Session) {
    if (session.trusted) this.db = await connect(session)
    return this.snapshot()
  }

  async snapshot(): Promise<Snapshot> {
    if (!this.db) return { ...this.catalog, pins: this.pins, pending: [...this.queue.values()] }
    const tx = this.db.transaction(['catalog', 'pins', 'outbox'])
    const [catalog, pins, pending] = await Promise.all([
      tx.objectStore('catalog').get('head'),
      tx.objectStore('pins').get('folders'),
      tx.objectStore('outbox').getAll(),
      tx.done,
    ])
    return { ...(catalog ?? empty()), pins, pending: pending as Operation[] }
  }

  async append(draft: Draft, blob?: Blob): Promise<Operation> {
    const attachment = blob && { hash: '', blob }
    if (!this.db) {
      const op = { ...draft, deviceSequence: ++this.sequence }
      if (attachment) this.blobs.set(op.entityId, attachment)
      this.queue.set(op.deviceSequence, op)
      return op
    }
    // Allocate the sequence, save bytes, and publish the draft in one transaction
    // even if two windows save at the same instant or the final write hits quota.
    const tx = this.db.transaction(['outbox', 'blobs'], 'readwrite', { durability: 'strict' })
    const [deviceSequence] = await Promise.all([
      tx.objectStore('outbox').add(draft),
      attachment && tx.objectStore('blobs').put(attachment, draft.entityId),
      tx.done,
    ])
    return { ...draft, deviceSequence }
  }

  async document(id: string) {
    return this.db ? this.db.get('documents', id) : this.docs.get(id)
  }
  async cachedIds() {
    return this.db ? this.db.getAllKeys('documents') : [...this.docs.keys()]
  }
  async allDocuments() {
    return this.db ? this.db.getAll('documents') : [...this.docs.values()]
  }
  async cache(doc: Document) {
    if (!this.db) {
      this.docs.set(doc.id, doc)
      return
    }
    await this.db.put('documents', doc, doc.id)
  }
  async blob(id: string) {
    return this.db ? this.db.get('blobs', id) : this.blobs.get(id)
  }
  // The editor and the offline download can request the same image concurrently.
  download(entry: Entry, signal: AbortSignal) {
    const key = `${entry.id}:${entry.hash}`
    let pending = this.downloads.get(key)
    if (!pending) {
      pending = download(entry, signal).finally(() => this.downloads.delete(key))
      this.downloads.set(key, pending)
    }
    return pending
  }
  async pin(entry: Entry, blob: Blob) {
    const data = { hash: entry.hash, blob }
    if (this.db) await this.db.put('blobs', data, entry.id)
    else this.blobs.set(entry.id, data)
  }
  async configure(folders: string[]) {
    if (!this.db) {
      this.pins = folders
      return
    }
    const tx = this.db.transaction(['catalog', 'pins', 'blobs', 'outbox'], 'readwrite')
    const blobs = tx.objectStore('blobs')
    const [head, ids, pending] = await Promise.all([
      tx.objectStore('catalog').get('head'),
      blobs.getAllKeys(),
      tx.objectStore('outbox').getAll(),
    ])
    const keep = new Set(pending.filter((op) => op.kind === 'asset').map((op) => op.entityId))
    for (const entry of head?.entries ?? []) if (pinned(entry, folders)) keep.add(entry.id)
    await Promise.all([
      tx.objectStore('pins').put(folders, 'folders'),
      ...ids.filter((id) => !keep.has(id)).map((id) => blobs.delete(id)),
      tx.done,
    ])
  }

  // Advance only from the catalog actually compared with the server. Web Locks
  // avoid duplicate uploads, but correctness does not depend on lock support.
  async accept(after: number, head: Catalog, docs: Document[], acknowledged: Operation[], removed?: Iterable<Entry>) {
    if (!this.db) {
      if (this.catalog.cursor !== after) return false
      this.catalog = head
      if (removed) for (const { id } of removed) {
        this.blobs.delete(id)
        this.docs.delete(id)
      }
      for (const doc of docs) this.docs.set(doc.id, doc)
      for (const op of acknowledged) this.queue.delete(op.deviceSequence)
      return true
    }
    const tx = this.db.transaction(['catalog', 'documents', 'outbox', 'blobs', 'pins', 'private'], 'readwrite', {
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
    if (removed) for (const { id, kind } of removed) {
      if (kind === 'asset') deletions.push(tx.objectStore('blobs').delete(id))
      if (kind === 'note') {
        deletions.push(tx.objectStore('documents').delete(id))
        for (const key of ['drafts:', 'chat:', 'chat-icons:'])
          deletions.push(tx.objectStore('private').delete(key + id))
      }
    }
    // Retire local upload bytes only together with their durable receipts.
    const uploaded = new Set(acknowledged.filter((op) => op.kind === 'asset').map((op) => op.entityId))
    if (uploaded.size && folders?.length) {
      for (const entry of head.entries) if (pinned(entry, folders)) uploaded.delete(entry.id)
    }
    await Promise.all([
      catalog.put(head, 'head'),
      ...deletions,
      ...Array.from(uploaded, (id) => tx.objectStore('blobs').delete(id)),
      ...docs.map((doc) => tx.objectStore('documents').put(doc, doc.id)),
      ...acknowledged.map((op) => tx.objectStore('outbox').delete(op.deviceSequence)),
      tx.done,
    ])
    return true
  }

  async clear() {
    const warning = 'Another change is pending. Sync before forgetting this device.'
    if (this.db) {
      const names = Array.from(this.db.objectStoreNames)
      const tx = this.db.transaction(names, 'readwrite', { durability: 'strict' })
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
      this.pins = undefined
    }
  }
}
