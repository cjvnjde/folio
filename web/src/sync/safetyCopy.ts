import type { Session } from '../session/session'
import { readStoredJSON, store, storedKeys } from '../lib/storage'
import { encode } from '../lib/text'
import { validateText } from '../vault/validation'
import { sha256 } from '../lib/sha256'
import { namespace, seen, type Draft, type Repository, type Snapshot } from './storage'

/** A change that is on its way into IndexedDB, or that waits in a field which stays open. */
export type Unstored = Omit<Draft, 'deviceId' | 'clockOffsetMs' | 'file'> & {
  /** The new content of a canvas or text file, and the hash of what it takes the place of. */
  content?: { text: string; marked: boolean; before: string }
}

const start = (session: Session) => namespace(session) + ':typed:'

/**
 * A copy of what was typed right before the page went out of sight. IndexedDB stores it a moment
 * later, and a phone can end a page before that. Only the local storage has it at once.
 */
export class SafetyCopy {
  private key?: string

  /** From now on, no other page takes over what this one keeps. */
  start(session: Session, signal: AbortSignal) {
    if (!session.trusted) return
    this.key = start(session) + crypto.randomUUID()
    // The browser gives the lock back when it ends the page.
    void navigator.locks
      ?.request(this.key, () => new Promise((done) => signal.addEventListener('abort', done, { once: true })))
      .catch(() => {})
  }

  /** Takes the place of the last copy. Without a change nothing is kept. */
  keep(changes: Unstored[]) {
    if (this.key) store(this.key, changes.length ? JSON.stringify(changes) : null)
  }
}

async function putBack({ content, ...change }: Unstored, session: Session, repo: Repository, head: Snapshot) {
  try {
    if (change.text !== undefined) validateText(change.text)
  } catch {
    return // The server would never take it.
  }
  const draft: Draft = { ...change, deviceId: session.deviceId, clockOffsetMs: head.offset, seen: seen(head) }
  let blob: Blob | undefined
  if (content) {
    blob = encode(content.text, content.marked)
    const hash = await sha256(await blob.arrayBuffer())
    if (hash === content.before) return
    draft.file = { hash, size: blob.size }
  }
  const { pending } = await repo.snapshot()
  const before = pending.find(({ opId }) => opId === draft.parentOpId)
  // The page can have stored it without knowing, or do so right now.
  await repo.append(draft, blob, before)
}

/** Puts what pages that are gone still had to store into the queue. Call it before the first look at that. */
export async function putBackTyped(session: Session, repo: Repository) {
  for (const key of session.trusted ? storedKeys(start(session)) : []) {
    const take = async () => {
      const changes = readStoredJSON(key)
      const head = await repo.snapshot()
      if (Array.isArray(changes))
        for (const change of changes as Unstored[]) await putBack(change, session, repo, head)
      store(key, null)
    }
    // A tab that is only out of sight stores it by itself.
    if (navigator.locks) await navigator.locks.request(key, { ifAvailable: true }, (free) => free && take())
    else await take()
  }
}

/** Whether a tab that is still there has something that is not stored yet. */
export const typedElsewhere = (session: Session) => storedKeys(start(session)).length > 0

/** The owner puts this device away. */
export function forgetTyped(session: Session) {
  for (const key of storedKeys(start(session))) store(key, null)
}
