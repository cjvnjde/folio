import { statusOf, type Entry } from '../api'
import { eachLimited } from '../lib/eachLimited'
import { errorMessage, outOfSpace } from '../lib/errors'
import { retryDelay } from '../lib/retryDelay'
import { fetchNotes } from './fetchNotes'
import { unreachable } from './health'
import { inTurn } from './inTurn'
import type { Repository, Snapshot } from './storage'

interface Events {
  /** Downloading began or ended. */
  changed: () => void
  failed: (error: unknown) => void
  /** Time to sync again after a failure, which then calls update. */
  retry: () => void
  /** The whole vault, as of that cursor, is on this device for the first time. */
  completed: (cursor: number) => Promise<void>
}

const complete = (catalog: Snapshot) => !!catalog.pins?.includes('')
// Moving a file leaves its bytes alone. A note also changes with its comments.
const version = ({ id, kind, hash, revision }: Entry) => `${id}:${kind === 'note' ? revision : hash}`

/**
 * Keeps every note and attachment of the vault on a trusted device. It works
 * beside the exchange with the server, so that a large file never holds up an
 * edit.
 */
export class OfflineCopy {
  /** Why some files are missing, until they are here. */
  error = ''
  /** They have no room on this device. */
  full = false
  private running?: AbortController
  private retry?: number
  private failures = 0
  private wanted?: Snapshot
  // The version of each file that is known to be here, so that not every change to the
  // vault has to look for all of them. An earlier one can come back later.
  private readonly here = new Map<string, string>()

  constructor(
    private readonly repo: Repository,
    // Only one tab downloads at a time. They share a lock with this name.
    private readonly lock: string,
    private readonly events: Events,
  ) {}

  get busy() {
    return !!this.running
  }

  /** Gets what is in the catalog and not on this device. Call it after every exchange. */
  update(catalog: Snapshot) {
    this.wanted = catalog
    if (this.running || this.retry !== undefined) return
    if (complete(catalog) && !this.unknown(catalog).length) return
    this.running = new AbortController()
    this.events.changed()
    void this.run(catalog, this.running.signal)
  }

  /** The next update tries again what failed, and doesn't wait for its time. */
  hurry() {
    clearTimeout(this.retry)
    this.retry = undefined
  }

  stop() {
    this.running?.abort()
    this.running = undefined
    this.hurry()
  }

  // Once the vault is complete, the exchange itself brings what is new in notes.
  private unknown(catalog: Snapshot) {
    const notes = !complete(catalog)
    return catalog.entries.filter(
      (entry) =>
        !entry.deleted && (entry.kind === 'asset' || (notes && entry.kind === 'note')) && !this.known(entry),
    )
  }

  private known(entry: Entry) {
    if (this.here.get(entry.id) === version(entry)) return true
    // Another tab can take the new one, and this tab wouldn't notice.
    this.here.delete(entry.id)
    return false
  }

  private async run(catalog: Snapshot, signal: AbortSignal) {
    let again = false
    try {
      const alive = () => this.repo.answers()
      await inTurn({ name: this.lock, signal, alive, wait: false }, () => this.download(catalog, signal))
      this.failures = 0
      this.error = ''
      this.full = false
      again = this.wanted?.cursor !== catalog.cursor
    } catch (error) {
      if (signal.aborted) return
      this.error = errorMessage(error)
      this.full = outOfSpace(error)
      this.events.failed(error)
      // The next exchange tries again after these: someone has to sign in or make room first.
      if (statusOf(error) !== 401 && !outOfSpace(error))
        this.retry = setTimeout(() => {
          this.retry = undefined
          this.events.retry()
        }, retryDelay(++this.failures))
    }
    if (signal.aborted) return
    this.running = undefined
    if (again) this.update(this.wanted!)
    this.events.changed()
  }

  private async download(catalog: Snapshot, signal: AbortSignal) {
    const missing: Entry[] = []
    await eachLimited(this.unknown(catalog), async (entry) => {
      if (await this.stored(entry)) this.here.set(entry.id, version(entry))
      else missing.push(entry)
    })
    const { quota, usage } = (await navigator.storage?.estimate?.()) ?? {}
    const size = missing.reduce((sum, entry) => sum + entry.size, 0)
    if (quota !== undefined && usage !== undefined && quota - usage < size)
      throw new DOMException('Not enough space for the offline vault.', 'QuotaExceededError')

    // A file can change or go away for good while others download.
    let { cursor } = catalog
    let live: Set<string> | undefined
    const current = (entry: Entry) => {
      const now = this.wanted!
      if (now.cursor !== cursor) {
        cursor = now.cursor
        live = new Set(now.entries.filter((one) => !one.deleted).map(version))
      }
      return !live || live.has(version(entry))
    }
    const keep = async (entry: Entry, store: () => Promise<void>) => {
      signal.throwIfAborted()
      if (!current(entry)) return
      await store()
      this.here.set(entry.id, version(entry))
    }
    const notes = new Map(missing.filter(({ kind }) => kind === 'note').map((entry) => [entry.id, entry]))
    await fetchNotes([...notes.keys()], signal, async (docs) => {
      await Promise.all(docs.map((doc) => keep(notes.get(doc.id)!, () => this.repo.cache(doc))))
    })
    const failures: unknown[] = []
    await eachLimited(missing, async (entry) => {
      if (entry.kind === 'note' || !current(entry)) return
      try {
        const file = await this.repo.download(entry, signal)
        await keep(entry, () => this.repo.pin(entry, file))
      } catch (error) {
        if (signal.aborted || outOfSpace(error) || statusOf(error) === 401 || unreachable(error)) throw error
        // The other files don't wait for one that the server can't give.
        failures.push(error)
      }
    })
    if (failures.length) throw failures[0]
    if (!complete(catalog)) await this.events.completed(catalog.cursor)
  }

  private async stored(entry: Entry) {
    if (entry.kind === 'asset') return (await this.repo.blob(entry.id))?.hash === entry.hash
    const doc = await this.repo.document(entry.id)
    if (!doc || doc.revision < entry.revision) return false
    return doc.revision > entry.revision || doc.hash === entry.hash
  }
}
