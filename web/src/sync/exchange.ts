import { api } from '../api'
import type { Document, Entry, Operation, Receipt, Session } from '../types'
import type { Repository, Snapshot } from './storage'

interface Page {
  receipts: Receipt[]
  cursor: number
}
interface Manifest {
  entries: Entry[]
  cursor: number
}
export function status(error: unknown) {
  return error instanceof Error && 'status' in error ? error.status : undefined
}

export async function identify(session: Session, signal: AbortSignal) {
  const start = Date.now()
  const active = await api<Session>('/api/session', { signal })
  if (
    active.ownerId !== session.ownerId ||
    active.vaultId !== session.vaultId ||
    active.deviceId !== session.deviceId
  ) {
    throw Object.assign(new Error('Sign in to the original vault on this device to resume syncing.'), {
      status: 401,
    })
  }
  return { ai: active.ai, offset: Math.round(Date.parse(active.serverTime) - (start + Date.now()) / 2) }
}

type Review = (receipt: Receipt) => void
async function push(queue: Operation[], repo: Repository, signal: AbortSignal, review?: Review) {
  let i = 0
  while (i < queue.length) {
    const op = queue[i]
    if (op.kind === 'asset') {
      const data = await repo.blob(op.entityId)
      if (!data) throw new Error('Pending attachment bytes are unavailable. Export your pending work.')
      const body = new FormData()
      body.append('operation', JSON.stringify(op))
      body.append('file', data.blob, op.path!.split('/').pop())
      const receipt = await api<Receipt>('/api/assets', { method: 'POST', body, signal })
      if (receipt.opId !== op.opId) throw new Error('Attachment receipt mismatch')
      if (receipt.merge) review?.(receipt)
      i++
      continue
    }
    // Do not publish any reference before its preceding attachment. Bound both
    // the op count and the encoded request size, including escaped text.
    const start = i
    const batch: string[] = []
    let length = 0
    while (i < queue.length && queue[i].kind !== 'asset' && batch.length < 50) {
      const encoded = JSON.stringify(queue[i])
      if (batch.length && length + encoded.length > 8_000_000) break
      batch.push(encoded)
      length += encoded.length
      i++
    }
    const body = `{"operations":[${batch.join(',')}]}`
    const { receipts } = await api<Page>('/api/sync', { method: 'POST', body, signal })
    if (receipts.length !== batch.length || receipts.some((r, n) => r.opId !== queue[start + n].opId)) {
      throw new Error('Incomplete sync receipt. Retrying safely.')
    }
    for (const receipt of receipts) if (receipt.merge) review?.(receipt)
  }
}

function metadata({ id, kind, path, hash, revision, size, deleted, trashGroup }: Receipt): Entry {
  return { id, kind, path, hash, revision, size, deleted, trashGroup }
}

// The POST cursor can skip unrelated operations. Only a complete change feed
// or an authoritative tree snapshot is allowed to advance the local cursor.
export async function compare(snapshot: Snapshot, signal: AbortSignal): Promise<Manifest> {
  if (snapshot.cursor < 0) return api('/api/tree', { signal })
  let cursor = snapshot.cursor
  let entries: Map<string, Entry> | undefined
  for (;;) {
    let page: Page
    try {
      page = await api(`/api/changes?after=${cursor}`, { signal })
    } catch (error) {
      if (status(error) !== 410) throw error
      return api('/api/tree', { signal })
    }
    if (!page.receipts.length) break
    if (page.cursor <= cursor || page.receipts[0].cursor !== cursor + 1) return api('/api/tree', { signal })
    entries ??= new Map(snapshot.entries.map((e) => [e.id, e]))
    for (const receipt of page.receipts) entries.set(receipt.id, metadata(receipt))
    cursor = page.cursor
  }
  return { cursor, entries: entries ? [...entries.values()] : snapshot.entries }
}

export async function eachLimited<T>(items: T[], run: (item: T) => Promise<void>) {
  let index = 0
  const workers = async () => {
    while (index < items.length) await run(items[index++])
  }
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, workers))
}

export async function exchange(
  repo: Repository,
  snapshot: Snapshot,
  offset: number,
  signal: AbortSignal,
  review?: Review,
) {
  await push(snapshot.pending, repo, signal, review)
  const head = await compare(snapshot, signal)
  if (head.cursor === snapshot.cursor && !snapshot.pending.length && head.entries === snapshot.entries)
    return false
  const old = new Map(snapshot.entries.map((entry) => [entry.id, entry]))
  const cached = new Set(await repo.cachedIds())
  for (const op of snapshot.pending) cached.add(op.entityId)
  const changed: Entry[] = []
  for (const entry of head.entries) {
    const previous = old.get(entry.id)
    old.delete(entry.id)
    if (entry.kind !== 'note' || entry.deleted || (!snapshot.pins && !cached.has(entry.id))) continue
    if (!previous || previous.deleted || previous.revision !== entry.revision || previous.hash !== entry.hash)
      changed.push(entry)
  }
  const docs: Document[] = []
  await eachLimited(changed, async (entry) => {
    const doc = await api<Document>(`/api/files/${entry.id}`, { signal })
    docs.push(doc)
  })
  signal.throwIfAborted()
  // A purge invalidates the cursor. Only IDs absent from the authoritative
  // replacement catalog, not soft-deleted items, can lose their local copies.
  return repo.accept(snapshot.cursor, { ...head, offset }, docs, snapshot.pending, old.values())
}
