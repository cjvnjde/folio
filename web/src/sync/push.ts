import { postOperations, statusOf, syncFailure, uploadAsset, type Operation, type Receipt } from '../api'
import { errorMessage } from '../lib/errors'
import { bytesKey, type Catalog, type Queued, type Repository, type Snapshot } from './storage'

/** Hears of every change that the server had to merge with others. */
export type Review = (receipt: Receipt) => void
type Blocked = NonNullable<Catalog['blocked']>
interface Push {
  repo: Repository
  signal: AbortSignal
  // What can leave the queue: what the server has confirmed so far, in order, and then
  // what lost its point.
  accepted: Queued[]
  // Stores that on this device. An upload can take minutes and may never
  // finish, and what came before it must not have to be sent again.
  settle: () => Promise<void>
  review?: Review
}
// An operation that can't be sent, mostly because the server turned it down. The item it
// is about may be gone for good.
interface Rejection {
  purged?: string
  reason?: string
}

// A rejected batch can already have a committed prefix, so the original
// operations are replayed one at a time to get positive receipts before
// retiring any. Never do that after network, identity or protocol failures.
function rejection(error: unknown, queue: Operation[]): Rejection {
  if (![400, 404, 409, 413, 422].includes(Number(statusOf(error)))) throw error
  const failed = syncFailure(error)
  return {
    purged: failed?.purged ? queue.find((op) => op.opId === failed.failedOpId)?.entityId : undefined,
    reason: statusOf(error) === 422 ? errorMessage(error).replace('Operation rejected: ', '') : undefined,
  }
}

async function upload(queued: Queued, { repo, signal, accepted, review }: Push) {
  const { file, ...op } = queued
  if (file && !(await repo.claim([queued])).size) {
    // A later version took its place, and the next exchange sends that.
    accepted.push(queued)
    return
  }
  const data = await repo.blob(bytesKey(queued))
  // No later attempt would find them either, and other work must not wait for that.
  if (!data) return { reason: 'its content is missing on this device' }
  let receipt: Receipt
  try {
    receipt = await uploadAsset(op, data.blob, op.path!.split('/').pop(), signal)
  } catch (error) {
    return rejection(error, [op])
  }
  if (receipt.opId !== op.opId) throw new Error('Attachment receipt mismatch')
  accepted.push(queued)
  if (receipt.merge) review?.(receipt)
}

async function post(batch: Queued[], encoded: string[], { repo, signal, accepted, review }: Push) {
  // A later edit can have taken the place of one. The next exchange sends that.
  const edits = batch.filter((op) => op.kind === 'edit')
  const left = edits.length ? await repo.claim(edits) : undefined
  const waits = (op: Queued) => op.kind !== 'edit' || !!left?.has(op.opId)
  const sent = batch.filter(waits)
  if (!sent.length) {
    accepted.push(...batch)
    return
  }
  let receipts: Receipt[]
  try {
    const body = encoded.filter((_, n) => waits(batch[n]))
    receipts = (await postOperations(body, signal)).receipts
  } catch (error) {
    const failed = syncFailure(error)
    const prefix = failed?.receipts
    if (
      failed &&
      Array.isArray(prefix) &&
      sent[prefix.length]?.opId === failed.failedOpId &&
      prefix.every((r, n) => r?.opId === sent[n].opId)
    ) {
      accepted.push(...batch.slice(0, batch.indexOf(sent[prefix.length])))
      for (const receipt of prefix) if (receipt.merge) review?.(receipt)
    }
    return rejection(error, sent)
  }
  if (receipts.length !== sent.length || receipts.some((r, n) => r.opId !== sent[n].opId)) {
    throw new Error('Incomplete sync receipt. Retrying safely.')
  }
  accepted.push(...batch)
  for (const receipt of receipts) if (receipt.merge) review?.(receipt)
}

// Answers in comments that wait on a device can still have what an earlier version of
// the app kept with them. The server refuses a message with unknown fields.
function encode({ thread, ...op }: Queued) {
  const messages = thread?.messages.map(({ id, author, text, at }) => ({ id, author, text, at }))
  return JSON.stringify(thread ? { ...op, thread: { ...thread, messages } } : op)
}

// Sends operations in order, and stops at the first that the server rejects.
async function send(queue: Queued[], to: Push): Promise<Rejection | undefined> {
  let i = 0
  while (i < queue.length) {
    let rejected: Rejection | undefined
    if (queue[i].kind === 'asset') {
      await to.settle()
      rejected = await upload(queue[i++], to)
    } else {
      // Do not publish any reference before its preceding attachment. Bound both
      // the op count and the encoded request size, including escaped text.
      const start = i
      const encoded: string[] = []
      let length = 0
      while (i < queue.length && queue[i].kind !== 'asset' && encoded.length < 50) {
        const op = encode(queue[i])
        if (encoded.length && length + op.length > 8_000_000) break
        encoded.push(op)
        length += op.length
        i++
      }
      rejected = await post(queue.slice(start, i), encoded, to)
    }
    if (rejected) return rejected
  }
}

// Whether these changes to an item that is gone for good only moved or deleted it. They would
// wait forever, and the owner could never sign out on this device. One that takes the item
// out of the trash stays: this device can have the last copy of what the owner wants back.
const pointless = (chain: Queued[]) => chain.every(({ kind }) => kind === 'move' || kind === 'trash')

/**
 * Sends everything that is pending. Returns what has to wait: the operations
 * that the server rejects and all that depend on them.
 */
export async function push(snapshot: Snapshot, to: Push): Promise<Blocked> {
  const { accepted } = to
  const queue = snapshot.pending
  const purged = new Set(snapshot.blocked?.filter((item) => item.purged).map((item) => item.id))
  if (!purged.size) {
    const rejected = await send(queue, to)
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
      let rejected: Rejection | undefined
      if (!purged.has(op.entityId)) {
        rejected = await send([op], to)
        if (!rejected) {
          if (path) paths.set(op.entityId, path)
          continue
        }
        if (rejected.purged) purged.add(rejected.purged)
      }
      if (purged.has(op.entityId) && pointless(queue.filter((one) => one.entityId === op.entityId))) {
        accepted.push(op)
        continue
      }
      blocked.push({
        id: op.entityId,
        path: path ?? op.entityId,
        purged: purged.has(op.entityId),
        reason: rejected?.reason,
      })
    }
    held.add(op.entityId)
    // Nothing else depends on the content of a file that is already there.
    if (op.kind !== 'edit' && op.kind !== 'thread' && !op.file) {
      if (old) barriers.add(old)
      if (path) barriers.add(path)
    }
    if (op.kind === 'asset' && !op.file && name) assets.add(name)
  }
  return blocked
}
