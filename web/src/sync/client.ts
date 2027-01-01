import { answerAgent, revokeSession, type AIConfig, type CanvasCall } from '../api'
import { errorMessage } from '../lib/errors'
import { leaveFields, openText } from '../lib/leaving'
import { store } from '../lib/storage'
import { newChatKey, type Session } from '../session/session'
import { availableName, dirname, noteName } from '../vault/paths'
import { validatePath } from '../vault/validation'
import { clearState, exchangeState, stateWaits, whenKept } from './appState'
import { AssetUrls } from './assetUrls'
import { clearSizes, openSizes, sizesWait, whenChosen } from './blockSizes'
import { Changes } from './changes'
import { clearDrawn, openDrawn } from './drawnSizes'
import { compare, exchange, identify } from './exchange'
import { exchangeSizes } from './exchangeSizes'
import { clearFolds, exchangeFolds, foldsWait, openFolds, whenFolded } from './folds'
import { Health, statusLabel } from './health'
import { LocalCopy } from './localCopy'
import { NoteReader } from './noteReader'
import { OfflineCopy } from './offlineCopy'
import { OpenAsset } from './openAsset'
import { OpenNote } from './openNote'
import type { Review } from './push'
import { Queries } from './queries'
import { saveExport } from './saveExport'
import { forgetTyped } from './safetyCopy'
import { Scheduler } from './scheduler'
import { namespace, recoverable, type Snapshot } from './storage'
import type { CanvasReader, Look, News, Vault, VaultActions, VaultState } from './types'

// What all devices share beside the vault.
const looks = {
  sizes: { wait: sizesWait, exchange: exchangeSizes },
  folds: { wait: foldsWait, exchange: exchangeFolds },
  state: { wait: stateWaits, exchange: exchangeState },
}
const everyLook = Object.keys(looks) as Look[]

/**
 * The vault of one session on this page. It ties the parts together: what is on
 * this device, the open note or canvas, the exchange with the server and when it happens.
 */
export class Client {
  private listeners = new Set<() => void>()
  private current?: Vault
  private ai: AIConfig
  private review?: Vault['review']
  private look?: CanvasReader
  // What other devices can have changed since this one asked.
  private readonly outdated = new Set(everyLook)
  private stopLooks?: () => void
  private sharing?: number
  private watchers = {
    tasks: new Set<() => void>(),
    chats: new Set<() => void>(),
    ai: new Set<() => void>(),
  }

  private readonly health: Health
  private readonly copy: LocalCopy
  private readonly scheduler: Scheduler
  private readonly offline: OfflineCopy
  private readonly note: OpenNote
  private readonly asset: OpenAsset
  private readonly urls: AssetUrls
  readonly actions: VaultActions

  constructor(session: Session) {
    this.ai = session.ai
    const health = (this.health = new Health(this.emit, () => this.scheduler.attempt()))
    const scheduler = (this.scheduler = new Scheduler({
      name: namespace(session) + ':events',
      run: this.exchange,
      possible: () => !health.expired && navigator.onLine,
      failed: (error) => {
        health.loading = false
        health.failed(error)
        return !health.expired && !health.storageError
      },
      changed: this.emit,
      asked: (call) => void this.answer(call),
      heard: (what) => this.watchers[what].forEach((heard) => heard()),
      looksChanged: (what) => void this.outdated.add(what),
      stateChanged: () => this.shareState(),
    }))
    const copy = (this.copy = new LocalCopy(session, health, {
      loaded: this.emit,
      elsewhere: this.adopt,
      forgotten: this.leave,
      appended: (op) => {
        this.note.relocate()
        if (op.file) scheduler.planLater()
        else scheduler.plan()
      },
    }))
    this.offline = new OfflineCopy(copy.repo, namespace(session) + ':offline', {
      changed: this.emit,
      failed: health.missed,
      retry: scheduler.attempt,
      completed: this.complete,
    })
    const reader = new NoteReader(copy, health, scheduler.sync)
    const note = (this.note = new OpenNote(copy, health, reader, {
      changed: this.emit,
      typed: () => scheduler.plan(),
    }))
    const asset = (this.asset = new OpenAsset(copy, health, scheduler.sync, {
      changed: this.emit,
      closed: () => {
        if (copy.data.pending.length) scheduler.plan()
      },
    }))
    this.urls = new AssetUrls(copy, health)
    const queries = new Queries(copy, health, note)
    const changes = new Changes(copy, note, asset, this.emit)
    this.actions = {
      setAI: this.setAI,
      lookWith: this.lookWith,
      watch: this.watch,
      at: (path) => copy.entries.find((entry) => !entry.deleted && entry.path === path),
      open: note.open,
      read: note.read,
      edit: note.edit,
      flush: this.flush,
      sync: this.sync,
      editOther: changes.editOther,
      editNote: changes.editNote,
      create: changes.create,
      upload: changes.upload,
      move: changes.move,
      trash: changes.trash,
      restore: changes.restore,
      thread: changes.thread,
      deleteThread: changes.deleteThread,
      assetURL: this.urls.url,
      openAsset: asset.open,
      readAsset: asset.text,
      editAsset: asset.edit,
      search: queries.search,
      searchSemantic: queries.searchSemantic,
      tags: queries.tags,
      tagged: queries.tagged,
      links: queries.links,
      exportPending: this.exportPending,
      signOut: this.signOut,
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private emit = () => {
    this.current = undefined
    for (const listener of this.listeners) listener()
  }
  snapshot = (): Vault => (this.current ??= { ...this.state(), ...this.actions, actions: this.actions })

  /** Something on the page is not on this device yet. */
  private get unsaved() {
    return this.note.unsaved || this.asset.unsaved
  }

  private get pending() {
    return this.copy.data.pending.length + Number(this.note.unsaved) + Number(this.asset.unsaved)
  }

  private state(): VaultState {
    const { health, copy, note, offline, scheduler, pending } = this
    const { trusted } = copy.session
    const blocked = copy.data.blocked ?? []
    // Without the server, what is missing on this device is no news.
    const missing = health.reachable ? offline.error : ''
    const trouble = health.storageError || health.error || blockedMessage(blocked, trusted)
    const incomplete = !trouble && !!missing
    return {
      entries: copy.entries,
      ai: this.ai,
      doc: note.view,
      restoring: !!note.view && copy.restoring(note.view.id),
      loading: health.loading,
      checked: health.checked,
      pending,
      review: this.review,
      online: health.online,
      expired: health.expired,
      error: trouble || missing,
      incomplete,
      status: statusLabel(health, {
        trusted,
        unsaved: this.unsaved,
        pending,
        blocked: blocked.length > 0,
        syncing: scheduler.busy || offline.busy,
        failed: !!health.error || incomplete,
        full: incomplete && offline.full,
      }),
      recovery: this.recovery(),
    }
  }

  start = () => {
    this.health.muted = false
    this.copy.start()
    const { signal } = this.copy
    const { scheduler, health } = this
    openSizes(this.copy.session.trusted)
    openFolds(this.copy.session.trusted)
    openDrawn(this.copy.session.trusted)
    const stops = [whenChosen, whenFolded].map((when) => when(() => scheduler.plan()))
    // Nobody may click any more when the owner puts this device away.
    stops.push(whenKept(() => this.shareState(document.hidden ? 0 : 500)))
    this.stopLooks = () => stops.forEach((stop) => stop())
    window.addEventListener('online', scheduler.attempt, { signal })
    window.addEventListener('focus', scheduler.attempt, { signal })
    window.addEventListener('offline', health.disconnected, { signal })
    window.addEventListener('beforeunload', this.warn, { signal })
    window.addEventListener('pagehide', () => this.keepTyped(), { signal })
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) {
          this.keepTyped(true)
          if (stateWaits()) this.shareState()
        } else {
          this.keepSafe(false)
          // The owner can come from another device. The connection can still seem to be there.
          this.outdated.add('state')
          scheduler.attempt()
        }
      },
      { signal },
    )
    scheduler.start()
    return this.stop
  }

  stop = () => {
    this.health.muted = true
    this.scheduler.stop()
    this.stopLooks?.()
    clearTimeout(this.sharing)
    this.offline.stop()
    this.note.stop()
    this.asset.stop()
    // The page can end between two saves, for example when a part of it breaks.
    if (!this.copy.forgotten) this.save()
    this.copy.stop()
    this.urls.clear()
  }

  /** The owner signed in again. */
  renew(session: Session) {
    if (session === this.copy.session) return
    this.copy.session = session
    this.scheduler.attempt()
  }

  private setAI = (config: AIConfig) => {
    this.ai = config
    this.emit()
    this.watchers.ai.forEach((heard) => heard())
  }

  private watch = (what: News, heard: () => void) => {
    this.watchers[what].add(heard)
    return () => {
      this.watchers[what].delete(heard)
    }
  }

  private lookWith = (look: CanvasReader) => {
    this.look = look
    return () => {
      if (this.look === look) this.look = undefined
    }
  }

  // Every browser of the owner is asked, and the first answer counts.
  private async answer(call: CanvasCall) {
    const result = await this.look?.(this.snapshot, call).catch((error: unknown) => ({
      error: errorMessage(error),
    }))
    if (result) await answerAgent(call.id, result).catch(() => {})
  }

  private warn = (event: BeforeUnloadEvent) => {
    // It is under way while the browser asks.
    this.keepTyped()
    if (!this.unsaved && (this.copy.session.trusted || !this.pending)) return
    event.preventDefault()
    event.returnValue = true
  }

  private save = () => {
    this.note.save()
    this.asset.save()
  }

  /** The page goes away, or only out of sight. */
  private keepTyped(hidden = false) {
    leaveFields(hidden)
    // It can be over before the storage answers.
    this.keepSafe(true)
    this.save()
    void this.flush().then(
      () => this.keepSafe(document.hidden),
      () => {},
    )
  }

  // Someone who looks at the page types on, and an old copy must never come back. Out of sight,
  // only what is not stored yet is in it, with the text of a field that stays open.
  private keepSafe(leaving: boolean) {
    const { copy, note, asset } = this
    if (copy.forgotten) return
    copy.safety.keep(leaving ? [...note.unstored(openText()), ...asset.unstored()] : [])
  }

  private flush = async () => {
    await this.note.flush()
    await this.asset.flush()
  }

  // Only when somebody asks for it. A pass by itself leaves out what was just drawn, or
  // the answer to each upload would start the next one.
  private sync = async () => {
    this.offline.hurry()
    await this.asset.flush()
    await this.scheduler.sync()
  }

  // One pass of the scheduler.
  private exchange = async () => {
    await this.note.flush()
    if (!navigator.onLine) throw new Error('Offline. Your changes are pending.')
    await this.copy.exclusively(this.reconcile)
    this.health.error = ''
  }

  private reconcile = async () => {
    const { copy, health } = this
    const { signal } = copy
    const previous = this.ai
    const before = await copy.repo.snapshot()
    const identified = identify(copy.session, signal)
    // Nothing goes out before it is clear that this is still the same vault. Without a
    // change to send, the question for news doesn't have to wait for that.
    const news = health.reachable && !before.pending.length ? compare(before, signal) : undefined
    news?.catch(() => {})
    const { offset, ai } = await identified
    // A settings save during identification wins over the older session response.
    if (this.ai === previous) this.ai = ai
    health.reached()
    let changed = false
    try {
      const review: Review = ({ id, path, cursor, merge }) => {
        if (merge && cursor > (this.review?.cursor ?? 0)) this.review = { id, path, cursor, summary: merge }
      }
      changed = await exchange(copy.repo, before, offset, signal, review, news)
      signal.throwIfAborted()
    } finally {
      // An exchange that breaks off can have sent a part of the queue.
      await copy.order(() => this.catchUp(before, changed))
    }
    copy.data.offset = offset
    health.checked = true
    health.loading = false
    // An earlier pass can have found no room on this device, and no save says that there
    // is some again.
    if (!this.unsaved) health.saved()
    if (copy.session.trusted) this.offline.update(copy.data)
    await this.exchangeLooks(signal)
    this.scheduler.listen()
  }

  // After the notes, so that the blocks and sections are there first.
  private async exchangeLooks(signal: AbortSignal) {
    for (const what of everyLook)
      if (this.outdated.has(what) || looks[what].wait()) await this.exchangeLook(what, signal)
  }

  // How something looks must not hold up what the owner writes: after trouble, the next pass
  // tries again.
  private async exchangeLook(what: Look, signal: AbortSignal) {
    this.outdated.delete(what)
    try {
      await looks[what].exchange(this.copy.session.vaultId, signal)
    } catch {
      this.outdated.add(what)
    }
  }

  // How the app was left goes to the other devices and comes from them without a pass. It
  // changes with every click, and the owner can look at the next device at once.
  private shareState(delay = 0) {
    clearTimeout(this.sharing)
    const share = () => {
      const { copy, health } = this
      // The first pass makes sure that this is still the same vault.
      if (health.checked && health.reachable) void this.exchangeLook('state', copy.signal)
      else this.outdated.add('state')
    }
    if (delay) this.sharing = setTimeout(share, delay)
    else share()
  }

  // Shows what an exchange stored, and tells the other tabs. IndexedDB returns
  // new objects even for a no-op focus refresh. Keep the current buffer and
  // widget identities until the shared head or outbox moves.
  private async catchUp(before: Snapshot, changed: boolean) {
    const shown = this.copy.data
    const stored = await this.copy.repo.snapshot()
    const moved = (from: Snapshot) =>
      from.cursor !== stored.cursor || from.pending.length !== stored.pending.length
    if (changed || moved(shown) || shown.pending.length || shown.pins?.length !== stored.pins?.length)
      await this.reload(stored)
    if (moved(before)) this.copy.announce('head')
  }

  private async reload(data?: Snapshot) {
    const { copy, note } = this
    data ??= await copy.repo.snapshot()
    const stored = note.view && (await copy.repo.document(note.view.id))
    copy.show(data)
    this.urls.update()
    note.update(stored ?? undefined)
    this.asset.update()
    this.emit()
  }

  // Another tab stored something.
  private adopt = (news: boolean) => {
    // The server is back. By itself, this tab can wait up to a minute before it asks again.
    if (news && !this.health.online) this.scheduler.attempt()
    void this.copy
      .order(() => this.reload())
      .then(() => {
        const { pending } = this.copy.data
        if (this.note.unsaved || pending.some((op) => !op.file)) this.scheduler.plan()
        else if (pending.length) this.scheduler.planLater()
      }, this.health.notSaved)
  }

  // Another tab signed out.
  private leave = () => {
    this.stop()
    if (!this.unsaved) location.reload()
    else this.health.notSaved(new Error('Device forgotten in another tab.'))
  }

  // Once the whole vault is here, every exchange brings the new notes itself.
  // One that is running still thinks otherwise, so wait for its end.
  private complete = (cursor: number) =>
    this.copy.exclusively(async () => {
      if (!(await this.copy.repo.configure([''], cursor))) return
      this.copy.data.pins = ['']
      this.copy.announce('head')
    })

  // Offers the edits to a note that is gone for good on the server.
  private recovery(): Vault['recovery'] {
    const { copy } = this
    const item = copy.data.blocked?.find(
      ({ id, purged }) => purged && recoverable(copy.data.pending.filter((op) => op.entityId === id)),
    )
    if (!item) return
    const save = () =>
      copy.exclusively(() =>
        copy.order(async () => {
          await this.note.persist()
          const id = crypto.randomUUID()
          const name = noteName(item.path)
          const path = availableName(copy.entries, dirname(item.path), name + ' (recovered).md')
          validatePath(copy.entries, path, 'note')
          await copy.repo.recover(item.id, id, path)
          await this.reload()
          copy.announce('write')
          this.scheduler.plan()
          return copy.entry(id)
        }),
      )
    return { path: item.path, save }
  }

  private exportPending = async () => {
    const { copy, note } = this
    await copy.settled()
    const unsaved = note.unsaved && note.view ? note.view : undefined
    await saveExport(copy.repo, copy.data, unsaved, this.asset.draft)
  }

  // Signing out removes everything from this device, so all of it has to be on
  // the server while there is still a session to send it with.
  private signOut = async () => {
    await this.sync()
    if (this.unsaved || (await this.copy.repo.snapshot()).pending.length)
      throw new Error('Some changes could not sync. Recover or export them before you sign out.')
    await revokeSession()
    await this.forget()
  }

  private forget = async () => {
    const { copy } = this
    await this.flush()
    await copy.order(async () => {
      if (this.unsaved) throw new Error('Changes are pending. Sync before forgetting this device.')
      // A download that ends now would put its file back.
      this.offline.stop()
      await copy.repo.clear()
      clearSizes()
      clearFolds()
      clearState()
      clearDrawn()
      forgetTyped(copy.session)
      store(newChatKey(copy.session), null)
      copy.forgotten = true
    })
    copy.announce('forget')
    this.stop()
  }
}

function blockedMessage(blocked: NonNullable<Snapshot['blocked']>, trusted: boolean) {
  if (!blocked.length) return ''
  const names = blocked.map(({ path, purged, reason }) => {
    const why = purged ? 'permanently deleted' : reason
    return why ? `${path} (${why})` : path
  })
  const where = trusted ? 'Drafts kept on this device.' : 'Keep this tab open or export pending work.'
  return `Could not sync ${names.join(', ')}. ${where}`
}
