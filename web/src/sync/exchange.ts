import {
  ApiError,
  getChanges,
  getDocument,
  getSession,
  getTree,
  statusOf,
  type Document,
  type Entry,
  type Page,
  type Receipt,
  type Tree,
} from '../api'
import { sameSession, type Session } from '../session/session'
import { fetchNotes } from './fetchNotes'
import { push, type Review } from './push'
import type { Catalog, Queued, Repository, Snapshot } from './storage'

export async function identify(session: Session, signal: AbortSignal) {
  const start = Date.now()
  const active = await getSession(signal)
  if (!sameSession(session, active))
    throw new ApiError('Sign in to the original vault on this device to resume syncing.', 401)
  return { ai: active.ai, offset: Math.round(Date.parse(active.serverTime) - (start + Date.now()) / 2) }
}

function metadata(receipt: Receipt): Entry {
  const { id, kind, path, hash, revision, size, editedAt, deleted, trashGroup, deletedAt } = receipt
  return { id, kind, path, hash, revision, size, editedAt, deleted, trashGroup, deletedAt }
}

// The POST cursor can skip unrelated operations. Only a complete change feed
// or an authoritative tree snapshot is allowed to advance the local cursor.
export async function compare(snapshot: Snapshot, signal: AbortSignal): Promise<Tree> {
  // An older version of Folio stored no dates here. The feed only has those of later changes.
  if (snapshot.cursor < 0 || snapshot.entries.some((entry) => !entry.editedAt)) return getTree(signal)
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
  /** What compare found already, if nothing waits to be sent. */
  news?: Promise<Tree>,
) {
  const accepted: Queued[] = []
  // What this device last compared with the server, and how many of the
  // accepted operations have left its queue since.
  let last = snapshot
  let retired = 0
  let changed = false

  async function store(blocked: Catalog['blocked']) {
    const head = await (news ?? compare(last, signal))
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
    await fetchNotes(
      stale.map((entry) => entry.id),
      signal,
      (some) => void docs.push(...some),
    )
    // One that is gone since the comparison fails here, and the next pass knows about it.
    const found = new Set(docs.map((doc) => doc.id))
    for (const { id } of stale) if (!found.has(id)) docs.push(await getDocument(id, signal))
    signal.throwIfAborted()
    const done = accepted.slice(retired)
    // A purge invalidates the cursor. Only IDs absent from the authoritative
    // replacement catalog, not soft-deleted items, can lose their local copies.
    if (await repo.accept(last.cursor, { ...head, offset, blocked }, docs, done, old.values())) {
      retired += done.length
      changed = true
    }
  }

  const blocked = await push(snapshot, {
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
