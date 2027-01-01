import type { Entry } from '../api'
import type { Session } from '../session/session'
import { editTime } from '../vault/dates'
import type { Health } from './health'
import { inTurn } from './inTurn'
import { keepSame, project } from './model'
import { putBackTyped, SafetyCopy } from './safetyCopy'
import { bytesKey, namespace, Repository, seen, type Draft, type Queued, type Snapshot } from './storage'

type Intent = Omit<Draft, 'opId' | 'deviceId' | 'editedAt' | 'clockOffsetMs'>

/** What the tabs of one vault tell each other: something is stored, or all of it is gone. */
/**
 * What a tab tells the others: it has something new from the server, it stored a change, or the
 * owner removed the vault from this device.
 */
type Message = 'head' | 'write' | 'forget'

interface Events {
  /** What this device had from the last visit is here. */
  loaded: () => void
  /** Another tab stored something, which can be news from the server. */
  elsewhere: (news: boolean) => void
  /** Another tab removed the vault from this device. */
  forgotten: () => void
  /** A change waits to be sent. */
  appended: (op: Queued) => void
}

/**
 * The vault on this device, as the page works with it: what the server had at
 * the last sync, the changes since then, and one order for all local work.
 */
export class LocalCopy {
  readonly repo = new Repository()
  readonly safety = new SafetyCopy()
  /** The state at the last sync, and the changes that wait to be sent. */
  data: Snapshot = { entries: [], cursor: -1, pending: [], offset: 0 }
  /** The entries with those changes applied. */
  entries: Entry[] = []
  /** The vault was removed from this device. Nothing may be written anymore. */
  forgotten = false
  private controller = new AbortController()
  private channel?: BroadcastChannel
  private loaded?: Promise<void>
  private serial: Promise<unknown> = Promise.resolve()

  constructor(
    public session: Session,
    private readonly health: Health,
    private readonly events: Events,
  ) {}

  /** Aborts when the page stops using this copy. */
  get signal() {
    return this.controller.signal
  }

  start() {
    this.controller = new AbortController()
    this.safety.start(this.session, this.signal)
    if (!this.session.trusted || typeof BroadcastChannel === 'undefined') return
    this.channel = new BroadcastChannel(namespace(this.session))
    this.channel.onmessage = ({ data }: MessageEvent<Message>) => {
      if (data !== 'forget') return this.events.elsewhere(data === 'head')
      this.forgotten = true
      this.events.forgotten()
    }
  }

  stop() {
    this.controller.abort()
    this.channel?.close()
    this.channel = undefined
  }

  announce(message: Message) {
    this.channel?.postMessage(message)
  }

  load() {
    return (this.loaded ??= this.read().then(
      (data) => {
        this.show(data)
        this.health.saved()
        this.health.loading = data.cursor < 0 && navigator.onLine
        this.events.loaded()
      },
      (error) => {
        // The next attempt opens it again.
        this.loaded = undefined
        this.health.loading = false
        this.health.notSaved(error)
        throw error
      },
    ))
  }

  private async read() {
    const { repo, session } = this
    const data = await repo.start(session)
    try {
      await putBackTyped(session, repo)
    } catch (error) {
      // It stays where it is, for the next start.
      console.error(error)
      return data
    }
    return repo.snapshot()
  }

  // Only serialize local work. Never put network I/O in front of a keystroke.
  order<T>(work: () => Promise<T>): Promise<T> {
    const task = this.serial.then(async () => {
      await this.load()
      if (this.forgotten) throw new Error('This device was forgotten.')
      return work()
    })
    this.serial = task.catch(() => {})
    return task
  }

  /** Waits for the local work that is under way. */
  async settled() {
    await this.serial
  }

  // Only one tab at a time talks to the server about the queue they share.
  exclusively<T>(work: () => Promise<T>) {
    const alive = () => this.repo.answers()
    return inTurn({ name: namespace(this.session), signal: this.signal, alive }, work)
  }

  show(data: Snapshot) {
    this.data = data
    this.entries = keepSame(this.entries, project(data))
  }

  entry(id: string) {
    const entry = this.entries.find((e) => e.id === id)
    if (!entry) throw new Error('Item not found.')
    return entry
  }

  /** The change to an item that the next one builds on, while it waits to be sent. */
  lastChange(id: string) {
    return this.data.pending.findLast((op) => op.entityId === id && op.kind !== 'thread')
  }

  // Typing saves every second, and whatever lists the entries is drawn again when one of
  // them changes. So their date follows the edits of a note once a minute.
  private outdated({ entityId, editedAt }: Queued) {
    const entry = this.entries.find((e) => e.id === entityId)
    return !!entry && Date.parse(editedAt) - editTime(entry) > 60_000
  }

  /** The content of an attachment, if this version of it is on this device. */
  async bytes(entry: Entry) {
    const change = this.data.pending.findLast((op) => op.entityId === entry.id && op.file)
    const local = await this.repo.blob(change ? bytesKey(change) : entry.id)
    return local && (!entry.revision || local.hash === entry.hash) ? local.blob : undefined
  }

  /** Whether a file leaves the trash here, but not on the server yet. */
  restoring(id: string) {
    return (
      this.data.pending.some((op) => op.kind === 'restore') &&
      this.data.entries.some((e) => e.id === id && e.deleted)
    )
  }

  /**
   * Stores a change, so that it reaches the server even if the page closes now. The next
   * edit of a note or version of a file can take the place of the one that it builds on.
   */
  async append(
    intent: Intent,
    blob?: Blob,
    editedAt = new Date().toISOString(),
    opId: string = crypto.randomUUID(),
  ) {
    const last = intent.kind === 'edit' || intent.file ? this.lastChange(intent.entityId) : undefined
    const before = last?.opId === intent.parentOpId ? last : undefined
    const draft: Draft = {
      ...intent,
      editedAt,
      deviceId: this.session.deviceId,
      opId,
      clockOffsetMs: this.data.offset,
      seen: seen(this.data),
    }
    let op: Queued
    try {
      op = await this.repo.append(draft, blob, before)
    } catch (error) {
      this.health.notSaved(error)
      throw error
    }
    // It is there already if an earlier attempt only seemed to fail.
    const gone = [op.opId, before && op.parentOpId !== before.opId ? before.opId : undefined]
    this.data.pending = this.data.pending.filter(({ opId }) => !gone.includes(opId))
    this.data.pending.push(op)
    if (op.kind !== 'thread' && (op.kind !== 'edit' || this.outdated(op)))
      this.entries = project({ entries: this.entries, pending: [op] })
    this.announce('write')
    this.events.appended(op)
    return op
  }
}
