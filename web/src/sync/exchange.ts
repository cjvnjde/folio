import { eachLimited } from '../lib/eachLimited'
import {
  ApiError,
  getChanges,
  getDocument,
  getSession,
  getTree,
  postOperations,
  statusOf,
  syncFailure,
  uploadAsset,
  type Document,
  type Entry,
  type Operation,
  type Page,
  type Receipt,
  type Tree,
} from '../api'
import { sameSession, type Session } from '../session/session'
import type { Catalog, Repository, Snapshot } from './storage'

export async function identify(session: Session, signal: AbortSignal) {
  const start = Date.now()
  const active = await getSession(signal)
  if (!sameSession(session, active))
    throw new ApiError('Sign in to the original vault on this device to resume syncing.', 401)
  return { ai: active.ai, offset: Math.round(Date.parse(active.serverTime) - (start + Date.now()) / 2) }
}

type Review = (receipt: Receipt) => void
type Blocked = NonNullable<Catalog['blocked']>
interface Push {
  repo: Repository
  signal: AbortSignal
  // What the server has confirmed so far, in order.
  accepted: Operation[]
  // Stores that on this device. An upload can take minutes and may never
  // finish, and what came before it must not have to be sent again.
  settle: () => Promise<void>
  review?: Review
}
// The server turned an operation down. The item it is about may be gone for good.
interface Rejection {
  purged?: string
}

// A rejected batch can already have a committed prefix, so the original
// operations are replayed one at a time to get positive receipts before
// retiring any. Never do that after network, identity or protocol failures.
function rejection(error: unknown, queue: Operation[]): Rejection {
  if (![400, 404, 409, 413, 422].includes(Number(statusOf(error)))) throw error
  const failed = syncFailure(error)
  return { purged: failed?.purged ? queue.find((op) => op.opId === failed.failedOpId)?.entityId : undefined }
}

async function upload(op: Operation, { repo, signal, accepted, review }: Push) {
  const data = await repo.blob(op.entityId)
  if (!data) throw new Error('Pending attachment bytes are unavailable. Export your pending work.')
  let receipt: Receipt
  try {
    receipt = await uploadAsset(op, data.blob, op.path!.split('/').pop(), signal)
  } catch (error) {
    return rejection(error, [op])
  }
  if (receipt.opId !== op.opId) throw new Error('Attachment receipt mismatch')
  accepted.push(op)
  if (receipt.merge) review?.(receipt)
}

async function post(batch: Operation[], encoded: string[], { signal, accepted, review }: Push) {
  let receipts: Receipt[]
  try {
    receipts = (await postOperations(encoded, signal)).receipts
  } catch (error) {
    const failed = syncFailure(error)
    const prefix = failed?.receipts
    if (
      failed &&
      Array.isArray(prefix) &&
      batch[prefix.length]?.opId === failed.failedOpId &&
      prefix.every((r, n) => r?.opId === batch[n].opId)
    ) {
      accepted.push(...batch.slice(0, prefix.length))
      for (const receipt of prefix) if (receipt.merge) review?.(receipt)
    }
    return rejection(error, batch)
  }
  if (receipts.length !== batch.length || receipts.some((r, n) => r.opId !== batch[n].opId)) {
    throw new Error('Incomplete sync receipt. Retrying safely.')
  }
  accepted.push(...batch)
  for (const receipt of receipts) if (receipt.merge) review?.(receipt)
}

// Sends operations in order, and stops at the first that the server rejects.
async function send(queue: Operation[], push: Push): Promise<Rejection | undefined> {
  let i = 0
  while (i < queue.length) {
    let rejected: Rejection | undefined
    if (queue[i].kind === 'asset') {
      await push.settle()
      rejected = await upload(queue[i++], push)
    } else {
      // Do not publish any reference before its preceding attachment. Bound both
      // the op count and the encoded request size, including escaped text.
      const start = i
      const encoded: string[] = []
      let length = 0
      while (i < queue.length && queue[i].kind !== 'asset' && encoded.length < 50) {
        const op = JSON.stringify(queue[i])
        if (encoded.length && length + op.length > 8_000_000) break
        encoded.push(op)
        length += op.length
        i++
      }
      rejected = await post(queue.slice(start, i), encoded, push)
    }
    if (rejected) return rejected
  }
}

// Sends everything that is pending. Returns what has to wait: the operations
// that the server rejects and all that depend on them.
async function pushAll(snapshot: Snapshot, push: Push): Promise<Blocked> {
  const { accepted } = push
  const queue = snapshot.pending
  const purged = new Set(snapshot.blocked?.filter((item) => item.purged).map((item) => item.id))
  if (!purged.size) {
    const rejected = await send(queue, push)
    if (!rejected) return []
    if (rejected.purged) purged.add(rejected.purged)
  }

  const blocked: Blocked = []
  const paths = new Map(snapshot.entries.map((e) => [e.id, e.path]))
  for (const op of accepted) if (op.path) paths.set(op.entityId, op.path)
  const held = new Set<string>()
  const barriers = new Set<string>()
  const assets = new Set<string>()
  for (const op of queue.slice(accepted.length)) {
    const old = paths.get(op.entityId)
    const path = op.path ?? old
    const name = path?.split('/').at(-1)
    const dependent =
      held.has(op.entityId) ||
      [...barriers].some((p) =>
        [old, path].some((v) => v && (v === p || v.startsWith(p + '/') || p.startsWith(v + '/'))),
      ) ||
      [...assets].some((file) => {
        const content = op.text ?? (op.thread && JSON.stringify(op.thread)) ?? ''
        return (
          content.includes(file) ||
          content.includes(encodeURIComponent(file)) ||
          content.includes(encodeURIComponent(file).replaceAll('(', '%28').replaceAll(')', '%29'))
        )
      })
    if (!dependent) {
      if (!purged.has(op.entityId)) {
        const rejected = await send([op], push)
        if (!rejected) {
          if (path) paths.set(op.entityId, path)
          continue
        }
        if (rejected.purged) purged.add(rejected.purged)
      }
      blocked.push({ id: op.entityId, path: path ?? op.entityId, purged: purged.has(op.entityId) })
    }
    held.add(op.entityId)
    if (op.kind !== 'edit' && op.kind !== 'thread') {
      if (old) barriers.add(old)
      if (path) barriers.add(path)
    }
    if (op.kind === 'asset' && name) assets.add(name)
  }
  return blocked
}

function metadata({ id, kind, path, hash, revision, size, deleted, trashGroup }: Receipt): Entry {
  return { id, kind, path, hash, revision, size, deleted, trashGroup }
}

// The POST cursor can skip unrelated operations. Only a complete change feed
// or an authoritative tree snapshot is allowed to advance the local cursor.
export async function compare(snapshot: Snapshot, signal: AbortSignal): Promise<Tree> {
  if (snapshot.cursor < 0) return getTree(signal)
  let cursor = snapshot.cursor
  let entries: Map<string, Entry> | undefined
  for (;;) {
    let page: Page
    try {
      page = await getChanges(cursor, signal)
    } catch (error) {
      if (statusOf(error) !== 410) throw error
      return getTree(signal)
    }
    if (!page.receipts.length) break
    if (page.cursor <= cursor || page.receipts[0].cursor !== cursor + 1) return getTree(signal)
    entries ??= new Map(snapshot.entries.map((e) => [e.id, e]))
    for (const receipt of page.receipts) entries.set(receipt.id, metadata(receipt))
    cursor = page.cursor
  }
  return { cursor, entries: entries ? [...entries.values()] : snapshot.entries }
}

/**
 * One round with the server: sends the pending operations, fetches what
 * changed, and stores both here. Tells whether anything on this device changed.
 */
export async function exchange(
  repo: Repository,
  snapshot: Snapshot,
  offset: number,
  signal: AbortSignal,
  review?: Review,
) {
  const accepted: Operation[] = []
  // What this device last compared with the server, and how many of the
  // accepted operations have left its queue since.
  let last = snapshot
  let retired = 0
  let changed = false

  async function store(blocked: Catalog['blocked']) {
    const head = await compare(last, signal)
    const settled = !last.pending.length && !last.blocked?.length
    if (settled && head.cursor === last.cursor && head.entries === last.entries) return
    const old = new Map(last.entries.map((entry) => [entry.id, entry]))
    const cached = new Set(await repo.cachedIds())
    for (const op of snapshot.pending) cached.add(op.entityId)
    const stale: Entry[] = []
    for (const entry of head.entries) {
      const previous = old.get(entry.id)
      old.delete(entry.id)
      if (entry.kind !== 'note' || entry.deleted || (!last.pins && !cached.has(entry.id))) continue
      if (
        !previous ||
        previous.deleted ||
        previous.revision !== entry.revision ||
        previous.hash !== entry.hash
      )
        stale.push(entry)
    }
    const docs: Document[] = []
    await eachLimited(stale, async (entry) => {
      docs.push(await getDocument(entry.id, signal))
    })
    signal.throwIfAborted()
    const done = accepted.slice(retired)
    // A purge invalidates the cursor. Only IDs absent from the authoritative
    // replacement catalog, not soft-deleted items, can lose their local copies.
    if (await repo.accept(last.cursor, { ...head, offset, blocked }, docs, done, old.values())) {
      retired += done.length
      changed = true
    }
  }

  const blocked = await pushAll(snapshot, {
    repo,
    signal,
    accepted,
    review,
    async settle() {
      if (retired === accepted.length) return
      await store(last.blocked)
      last = await repo.snapshot()
    },
  })
  await store(blocked)
  return changed
}
