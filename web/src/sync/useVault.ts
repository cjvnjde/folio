import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  assetPath,
  changeEvents,
  getDocument,
  getLinks,
  getTagged,
  getTags,
  revokeSession,
  searchNotes,
  statusOf,
  type AIConfig,
  type Document,
  type Entry,
  type Hit,
  type Operation,
  type Revision,
  type Thread,
} from '../api'
import { imagePath } from '../vault/fileTypes'
import { groupTags, withoutNotes } from '../markdown/tags'
import type { Session } from '../session/session'
import type { Vault, VaultActions, VaultState } from './types'
import { exchange, identify } from './exchange'
import { LocalIndex } from './localIndex'
import {
  mapThreads,
  overlay,
  project,
  rebaseDraft,
  refresh,
  sameContent,
  withThread,
  type View,
} from './model'
import { availableName } from '../vault/paths'
import { validatePath, validateText } from '../vault/validation'
import { saveExport } from './offline'
import { OfflineCopy } from './offlineCopy'
import { retryDelay } from './retryDelay'
import { namespace, outOfSpace, recoverable, Repository, type Draft, type Snapshot } from './storage'
import { sha256 } from '../lib/sha256'
import { errorMessage } from '../lib/errors'

type Intent = Omit<Draft, 'opId' | 'deviceId' | 'editedAt' | 'clockOffsetMs'>

export class Client {
  private session: Session
  private ai: AIConfig
  private repo = new Repository()
  private data: Snapshot = { entries: [], cursor: -1, pending: [], offset: 0 }
  private entries: Entry[] = []
  private view: View | null = null
  private dirty?: { base: View; at: string }
  private index = new LocalIndex(this.repo)
  private urls = new Map<string, { hash: string; url: string }>()
  private listeners = new Set<() => void>()
  private current?: Vault
  private loading = true
  private online = navigator.onLine
  private expired = false
  private error = ''
  private storageError = ''
  private storageFull = false
  private checked = false
  private review?: Vault['review']
  private active = false
  private forgotten = false
  private channel?: BroadcastChannel
  private stream?: EventSource
  private controller = new AbortController()
  private loaded?: Promise<void>
  private serial: Promise<void> = Promise.resolve()
  private flight?: Promise<void>
  private again = false
  private retry = 0
  private offline: OfflineCopy
  private switchId = 0
  private saveTimer?: number
  private saveDeadline?: number
  private syncTimer?: number
  private syncDeadline?: number

  constructor(session: Session) {
    this.session = session
    this.ai = session.ai
    this.offline = new OfflineCopy(this.repo, namespace(session) + ':offline', {
      changed: () => this.emit(),
      failed: this.failed,
      retry: this.attempt,
      // From now on every exchange brings the new notes itself. One that is
      // running still thinks otherwise, so wait for its end.
      completed: (cursor) =>
        this.exclusively(async () => {
          if (!(await this.repo.configure([''], cursor))) return
          this.data.pins = ['']
          this.channel?.postMessage('head')
        }),
    })
  }
  private setAI = (config: AIConfig) => {
    this.ai = config
    this.emit()
  }

  private get pending() {
    return this.data.pending.length + Number(!!this.dirty)
  }
  private label() {
    if (this.storageFull) return 'Storage full'
    if (this.storageError) return 'Not saved'
    if (this.dirty) return 'Saving locally'
    if (this.expired) return 'Sign in to sync'
    if (!this.online) return this.pending ? `Offline · ${this.pending} pending` : 'Offline'
    if (this.flight || this.loading || this.offline.busy) return 'Syncing'
    if (this.data.blocked?.length) return 'Needs recovery'
    if (this.error || this.offline.error) return 'Sync failed'
    if (this.pending) return this.session.trusted ? 'Saved on device' : `${this.pending} pending`
    return this.checked ? 'Synced' : 'Connecting'
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  snapshot = (): Vault => (this.current ??= { ...this.state(), ...this.actions, actions: this.actions })
  private state(): VaultState {
    return {
      entries: this.entries,
      ai: this.ai,
      doc: this.view,
      restoring: !!this.view && this.restoring(this.view.id),
      loading: this.loading,
      pending: this.pending,
      review: this.review,
      online: this.online,
      expired: this.expired,
      error:
        this.storageError ||
        this.error ||
        (this.online && !this.expired && this.offline.error) ||
        (this.data.blocked?.length
          ? 'Could not sync ' +
            this.data.blocked.map((b) => b.path + (b.purged ? ' (permanently deleted)' : '')).join(', ') +
            (this.session.trusted
              ? '. Drafts kept on this device.'
              : '. Keep this tab open or export pending work.')
          : ''),
      status: this.label(),
      recovery: this.recovery(),
    }
  }
  private emit() {
    this.current = undefined
    for (const listener of this.listeners) listener()
  }

  private localFailure = (error: unknown) => {
    this.storageFull = outOfSpace(error)
    this.storageError = `${errorMessage(error)} Export pending work before leaving this page.`
    this.emit()
  }
  private failed = (error: unknown) => {
    if (!this.active || this.forgotten) return
    if (outOfSpace(error)) return this.localFailure(error)
    if (statusOf(error) === 401) {
      this.expired = true
      this.stream?.close()
      this.stream = undefined
    } else if (
      !navigator.onLine ||
      [502, 503, 504].includes(Number(statusOf(error))) ||
      error instanceof TypeError ||
      (error instanceof DOMException && error.name === 'TimeoutError')
    ) {
      this.online = false
    }
    this.error = this.online && !this.expired ? errorMessage(error) : ''
    this.emit()
  }

  private init() {
    return (this.loaded ??= this.repo.start(this.session).then(
      (data) => {
        this.data = data
        this.entries = project(data)
        this.loading = data.cursor < 0 && navigator.onLine
        this.emit()
      },
      (error) => {
        this.loading = false
        this.localFailure(error)
        throw error
      },
    ))
  }
  // Only serialize local work. Never put network I/O in front of a keystroke.
  private order<T>(work: () => Promise<T>): Promise<T> {
    const task = this.serial.then(async () => {
      await this.init()
      if (this.forgotten) throw new Error('This device was forgotten.')
      return work()
    })
    this.serial = task.then(
      () => {},
      () => {},
    )
    return task
  }

  private async reload(data?: Snapshot) {
    data ??= await this.repo.snapshot()
    const entries = project(data)
    const id = this.view?.id
    const entry = id ? entries.find((e) => e.id === id) : undefined
    const base = entry && (await this.repo.document(entry.id))
    this.data = data
    this.entries = entries
    if (this.urls.size) {
      const keep = new Map(entries.filter((e) => e.kind === 'asset' && !e.deleted).map((e) => [e.id, e]))
      for (const [id, shown] of this.urls) {
        const file = keep.get(id)
        if (file) {
          // A picture on the page keeps its URL when its upload is confirmed.
          if (sameContent({ hash: shown.hash, revision: 0 }, file)) shown.hash = file.hash
          continue
        }
        URL.revokeObjectURL(shown.url)
        this.urls.delete(id)
      }
    }
    if (!entry && !this.dirty) this.view = null
    if (entry && this.view) {
      if (this.dirty) {
        this.view = { ...this.view, path: entry.path }
        if (
          base &&
          !entry.deleted &&
          this.dirty.base.parentOpId &&
          !data.pending.some((op) => op.entityId === id)
        ) {
          const text = rebaseDraft(this.dirty.base.text, this.view.text, base.text)
          if (text !== undefined) {
            this.dirty.base = base
            this.view = { ...base, text, threads: mapThreads(base.threads, base.text, text) }
          }
        }
      } else this.view = refresh(this.view, entry, base, data.pending)
    }
    this.emit()
  }

  private receive = (event: MessageEvent) => {
    if (event.data === 'forget') {
      this.forgotten = true
      this.stop()
      if (!this.dirty) location.reload()
      else this.localFailure(new Error('Device forgotten in another tab.'))
      return
    }
    void this.order(() => this.reload()).then(() => {
      if (this.pending) this.planSync()
    }, this.localFailure)
  }
  private scheduleSave() {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(this.save, 140)
    this.saveDeadline ??= setTimeout(this.save, 850)
  }
  private planSync() {
    if (!this.active || this.expired || !navigator.onLine) return
    clearTimeout(this.syncTimer)
    this.syncTimer = setTimeout(this.attempt, 1000)
    this.syncDeadline ??= setTimeout(this.attempt, 5000)
  }
  private invalidate = () => {
    clearTimeout(this.syncTimer)
    this.syncTimer = setTimeout(this.attempt, 120)
  }
  private attempt = () => {
    void this.sync().catch(this.failed)
  }
  private save = () => {
    void this.flush().catch(this.localFailure)
  }
  private disconnected = () => {
    this.online = false
    this.emit()
  }
  private visibility = () => {
    if (document.hidden) this.save()
    else this.attempt()
  }
  private leaving = (event: BeforeUnloadEvent) => {
    if (this.dirty || (!this.session.trusted && this.pending)) {
      event.preventDefault()
      event.returnValue = true
    }
  }
  start = () => {
    this.active = true
    this.controller = new AbortController()
    if (this.session.trusted && typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(namespace(this.session))
      this.channel.onmessage = this.receive
    }
    window.addEventListener('online', this.attempt)
    window.addEventListener('focus', this.attempt)
    window.addEventListener('offline', this.disconnected)
    window.addEventListener('beforeunload', this.leaving)
    window.addEventListener('pagehide', this.save)
    document.addEventListener('visibilitychange', this.visibility)
    this.attempt()
    return this.stop
  }
  stop = () => {
    this.active = false
    this.controller.abort()
    this.offline.stop()
    // The page can end between two saves, for example when a part of it breaks.
    if (!this.forgotten) this.save()
    this.channel?.close()
    this.channel = undefined
    this.stream?.close()
    this.stream = undefined
    for (const timer of [this.saveTimer, this.saveDeadline, this.syncTimer, this.syncDeadline])
      clearTimeout(timer)
    window.removeEventListener('online', this.attempt)
    window.removeEventListener('focus', this.attempt)
    window.removeEventListener('offline', this.disconnected)
    window.removeEventListener('beforeunload', this.leaving)
    window.removeEventListener('pagehide', this.save)
    document.removeEventListener('visibilitychange', this.visibility)
    for (const { url } of this.urls.values()) URL.revokeObjectURL(url)
    this.urls.clear()
  }
  renew(session: Session) {
    if (session === this.session) return
    this.session = session
    this.attempt()
  }

  private edit = (id: string, changed?: string) => {
    const text = changed ?? id
    const doc = this.view
    if (!doc || (changed !== undefined && doc.id !== id) || doc.text === text) return
    this.dirty = { base: this.dirty?.base ?? doc, at: new Date().toISOString() }
    this.view = { ...doc, text, threads: mapThreads(doc.threads, doc.text, text) }
    this.emit()
    this.scheduleSave()
    this.planSync()
  }

  private async append(intent: Intent, blob?: Blob, editedAt = new Date().toISOString()) {
    const draft: Draft = {
      ...intent,
      editedAt,
      deviceId: this.session.deviceId,
      opId: crypto.randomUUID(),
      clockOffsetMs: this.data.offset,
    }
    let op: Operation
    try {
      op = await this.repo.append(draft, blob)
    } catch (error) {
      this.localFailure(error)
      throw error
    }
    this.data.pending.push(op)
    if (op.kind !== 'thread' && op.kind !== 'edit') {
      this.entries = project({ entries: this.entries, pending: [op] })
      if (this.view) {
        const changed = this.entries.find((e) => e.id === this.view!.id)
        if (changed) this.view = { ...this.view, path: changed.path, deleted: changed.deleted }
      }
    }
    this.channel?.postMessage('write')
    this.planSync()
    return op
  }

  private persist = async () => {
    clearTimeout(this.saveTimer)
    clearTimeout(this.saveDeadline)
    this.saveDeadline = undefined
    const doc = this.view,
      dirty = this.dirty
    if (!doc || !dirty) return
    const { base } = dirty
    try {
      validateText(doc.text)
    } catch (error) {
      this.localFailure(error)
      throw error
    }
    const op = await this.append(
      {
        kind: 'edit',
        entityId: doc.id,
        path: doc.path,
        text: doc.text,
        baseRevision: base.revision,
        parentOpId: base.parentOpId,
        baseText: base.parentOpId ? undefined : base.text,
      },
      undefined,
      dirty.at,
    )
    // A keystroke can arrive while IndexedDB commits. Advance that draft's
    // parent, never replace it with the snapshot we just saved.
    const saved = { ...doc, parentOpId: op.opId }
    if (this.dirty === dirty) {
      this.dirty = undefined
      this.view = saved
    } else if (this.dirty) this.dirty.base = saved
    this.storageError = ''
    this.storageFull = false
    this.emit()
  }
  private flush = () => this.order(this.persist)

  // Shows what an exchange stored, and tells the other tabs. IndexedDB returns
  // new objects even for a no-op focus refresh. Keep the current buffer and
  // widget identities until the shared head or outbox moves.
  private async catchUp(before: Snapshot, changed: boolean) {
    const shown = this.data
    const stored = await this.repo.snapshot()
    const moved = (from: Snapshot) =>
      from.cursor !== stored.cursor || from.pending.length !== stored.pending.length
    if (changed || moved(shown) || shown.pending.length || shown.pins?.length !== stored.pins?.length)
      await this.reload(stored)
    if (moved(before)) this.channel?.postMessage('head')
  }
  private async reconcile(signal: AbortSignal) {
    const previous = this.ai
    const { offset, ai } = await identify(this.session, signal)
    // A settings save during identification wins over the older session response.
    if (this.ai === previous) this.ai = ai
    this.expired = false
    this.online = true
    const snapshot = await this.repo.snapshot()
    let changed = false
    try {
      changed = await exchange(this.repo, snapshot, offset, signal, ({ id, path, cursor, merge }) => {
        if (merge && cursor > (this.review?.cursor ?? 0)) this.review = { id, path, cursor, summary: merge }
      })
      signal.throwIfAborted()
    } finally {
      // An exchange that breaks off can have sent a part of the queue.
      await this.order(() => this.catchUp(snapshot, changed))
    }
    this.data.offset = offset
    this.checked = true
    if (this.loading) {
      this.loading = false
      this.emit()
    }
    if (this.session.trusted) this.offline.update(this.data)
    this.listen()
  }
  private listen() {
    if (this.stream || typeof EventSource === 'undefined') return
    const stream = (this.stream = changeEvents())
    stream.onmessage = this.invalidate
    stream.onerror = () => {
      // The browser connects again by itself, except after an answer such as 502.
      // The next exchange that works opens another stream then.
      if (stream.readyState === EventSource.CLOSED && this.stream === stream) this.stream = undefined
      // Every attempt to connect ends here while the server is away. A planned
      // retry has to keep its growing delay.
      if (!this.retry) this.invalidate()
    }
  }
  // Only one tab at a time talks to the server about the queue they share.
  private async exclusively<T>(work: () => Promise<T>): Promise<T> {
    if (!navigator.locks) return work()
    return navigator.locks.request(namespace(this.session), { signal: this.controller.signal }, work)
  }
  private async drain() {
    do {
      this.again = false
      await this.flush()
      if (!navigator.onLine) throw new Error('Offline. Your changes are pending.')
      const { signal } = this.controller
      await this.exclusively(() => this.reconcile(signal))
      this.error = ''
      this.retry = 0
    } while (this.again && this.active)
  }
  private sync = () => {
    clearTimeout(this.syncTimer)
    clearTimeout(this.syncDeadline)
    this.syncDeadline = undefined
    if (this.flight) {
      this.again = true
      return this.flight
    }
    this.flight = this.drain()
      .catch((error) => {
        this.failed(error)
        if (this.active && !this.expired && !this.storageError && navigator.onLine) {
          clearTimeout(this.syncTimer)
          this.syncTimer = setTimeout(this.attempt, retryDelay(++this.retry))
        }
        throw error
      })
      .finally(() => {
        this.flight = undefined
        this.loading = false
        this.emit()
      })
    this.emit()
    return this.flight
  }

  private entry(id: string) {
    const entry = this.entries.find((e) => e.id === id)
    if (!entry) throw new Error('Item not found.')
    return entry
  }
  private restoring(id: string) {
    return (
      this.data.pending.some((op) => op.kind === 'restore') &&
      this.data.entries.some((e) => e.id === id && e.deleted)
    )
  }
  private read = async (id: string): Promise<View> => {
    await this.init()
    if (this.view?.id === id) return this.view
    const entry = this.entry(id)
    if (entry.deleted) throw new Error('This note is in the trash.')
    if (entry.kind !== 'note') throw new Error('Not a Markdown note.')
    const cached = overlay(entry, await this.repo.document(id), this.data.pending)
    const restoring = this.restoring(id)
    if (
      cached &&
      (cached.parentOpId ||
        cached.revision === entry.revision ||
        (restoring && cached.hash === entry.hash) ||
        !this.online ||
        this.expired)
    )
      return cached
    if (!this.online || this.expired) throw new Error('Note not downloaded on this device.')
    // Files in the server's trash cannot be fetched until the restore lands.
    if (restoring) await this.sync()
    try {
      const doc = await getDocument(id, this.controller.signal)
      await this.order(async () => {
        if (doc.revision < this.entry(id).revision) return
        try {
          await this.repo.cache(doc)
        } catch (error) {
          this.localFailure(error)
        }
      })
      const latest = this.entry(id)
      const source = latest.revision > doc.revision ? await this.repo.document(id) : doc
      const view = overlay(latest, source, this.data.pending)
      if (!view) throw new Error('The note changed while opening. Sync and try again.')
      return view
    } catch (error) {
      this.failed(error)
      if (cached && (!this.online || this.expired)) return cached
      throw error
    }
  }
  private editOther = (base: Document, text: string) =>
    this.order(async () => {
      const entry = this.entry(base.id)
      if (
        entry.deleted ||
        entry.kind !== 'note' ||
        entry.path !== base.path ||
        entry.revision !== base.revision ||
        entry.hash !== base.hash ||
        this.view?.id === entry.id ||
        this.data.pending.some((op) => op.entityId === entry.id)
      )
        throw new Error('The target note changed. Try again.')
      validateText(text)
      await this.append({
        kind: 'edit',
        entityId: entry.id,
        path: entry.path,
        text,
        baseRevision: base.revision,
        baseText: base.text,
      })
      this.emit()
    })

  private open = async (id: string | null) => {
    const turn = ++this.switchId
    if (id === (this.view?.id ?? null)) return true
    await this.init()
    if (turn !== this.switchId) return false
    const item = id && this.entries.find((entry) => entry.id === id)
    // Keep the old buffer editable during I/O. Commit the switch only once
    // the destination is ready and any intervening keystrokes are durable.
    const read = item && !item.deleted && item.kind === 'note' ? await this.read(item.id) : null
    return this.order(async () => {
      let next: View | null
      do {
        await this.persist()
        next = read && (await this.latest(read))
      } while (turn === this.switchId && this.dirty)
      if (turn !== this.switchId) return false
      this.view = next
      this.emit()
      return true
    })
  }
  // An exchange can store a newer version while a note is on its way here.
  private async latest(view: View) {
    const stored = await this.repo.document(view.id)
    const entry = this.entries.find((e) => e.id === view.id)
    return entry ? refresh(view, entry, stored, this.data.pending) : null
  }

  private async parents(path: string) {
    for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
      const folder = path.slice(0, i)
      if (!this.entries.some((e) => !e.deleted && e.path === folder)) {
        await this.append({
          kind: 'create',
          entityId: crypto.randomUUID(),
          fileKind: 'folder',
          path: folder,
          baseRevision: 0,
        })
      }
    }
  }
  private async add(path: string, kind: Entry['kind'], text?: string, file?: File) {
    validatePath(this.entries, path, kind)
    if (text !== undefined) validateText(text)
    await this.parents(path)
    const id = crypto.randomUUID()
    await this.append(
      { kind: file ? 'asset' : 'create', entityId: id, fileKind: kind, path, text, baseRevision: 0 },
      file,
    )
    this.emit()
    return this.entry(id)
  }
  private create = (path: string, kind: 'note' | 'folder', text = '') =>
    this.order(() => this.add(path, kind, kind === 'note' ? text : undefined))
  private upload = async (file: File, folder: string) => {
    if (file.size > this.session.uploadLimit) throw new Error('File exceeds the upload limit.')
    const note = /\.md$/i.test(file.name)
    const text = note
      ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
      : undefined
    return this.order(async () => {
      const requested = folder ? `${folder}/${file.name}` : file.name
      const existing =
        !note && this.entries.find((e) => e.kind === 'asset' && !e.deleted && e.path === requested)
      if (existing && (!existing.revision || existing.size === file.size)) {
        const pending = existing.hash ? undefined : await this.repo.blob(existing.id)
        const hash = pending ? await sha256(await pending.blob.arrayBuffer()) : existing.hash
        if (hash && hash === (await sha256(await file.arrayBuffer()))) return existing
      }
      const path = availableName(this.entries, folder, file.name)
      return this.add(path, note ? 'note' : 'asset', text, note ? undefined : file)
    })
  }
  private change(
    id: string,
    kind: 'move' | 'trash' | 'restore',
    path?: string,
    restoreRevision?: number,
    text?: string,
  ) {
    return this.order(async () => {
      await this.persist()
      const entry = this.entry(id)
      if (path !== undefined) {
        if (path === entry.path) return
        validatePath(this.entries, path, entry.kind, id)
        await this.parents(path)
      }
      const parent = this.data.pending.findLast((op) => op.entityId === id && op.kind !== 'thread')
      const op = await this.append({
        kind,
        entityId: id,
        path,
        baseRevision: entry.revision,
        parentOpId: parent?.opId,
        restoreRevision,
        text,
      })
      if (text !== undefined) {
        const doc = { ...entry, text, threads: [] as Thread[], parentOpId: op.opId }
        if (this.view?.id === id && !this.dirty)
          this.view = { ...doc, threads: mapThreads(this.view.threads, this.view.text, text) }
      }
      this.emit()
    })
  }
  private move = (id: string, path: string) => this.change(id, 'move', path)
  private trash = (id: string) => this.change(id, 'trash')
  private restore = async (id: string, version?: Revision) => {
    if (version && version.id !== id) throw new Error('This version belongs to a different file.')
    const text = version?.kind === 'note' ? (version.text ?? '') : undefined
    return this.change(id, 'restore', undefined, version?.revision, text)
  }
  private deleteThread = (thread: Thread) => this.thread(thread, undefined, true)
  private thread = async (thread: Thread, editMessageId?: string, deleteThread?: boolean) => {
    const id = thread.documentId
    const original = this.view?.id === id ? this.view : await this.read(id)
    await this.order(async () => {
      await this.persist()
      const base = this.view?.id === id ? (this.dirty?.base ?? this.view) : original
      const [mapped] = mapThreads([thread], original.text, base.text)
      const previous = base.threads.find((t) => t.id === thread.id)
      if (
        !deleteThread &&
        (!previous ||
          mapped.status === 'open' ||
          (mapped.status === 'resolved' && mapped.quote !== previous.quote)) &&
        (!mapped.quote || base.text.slice(mapped.from, mapped.to) !== mapped.quote)
      ) {
        throw new Error('The passage changed. Select it again before commenting.')
      }
      const last = this.data.pending.findLast((op) => op.entityId === id)
      const parentOpId = last?.kind === 'thread' && last.baseText === base.text ? last.opId : base.parentOpId
      await this.append({
        kind: 'thread',
        entityId: id,
        thread: mapped,
        editMessageId,
        deleteThread,
        baseRevision: base.revision,
        parentOpId,
        baseText: base.text,
      })
      if (this.view?.id === id) {
        const [visible] = mapThreads([mapped], base.text, this.view.text)
        this.view = {
          ...this.view,
          threads: withThread(this.view.threads, visible, { editMessageId, deleteThread }),
        }
      }
      this.emit()
    })
  }

  private assetURL = async (id: string) => {
    const entry = this.entry(id)
    if (entry.deleted) throw new Error('Attachment is in the trash.')
    const existing = this.urls.get(id)
    if (existing?.hash === entry.hash) return existing.url
    const local = await this.repo.blob(id)
    let blob = local && (!entry.revision || local.hash === entry.hash) ? local.blob : undefined
    if (!blob) {
      if (!this.online || this.expired) throw new Error('Attachment not downloaded on this device.')
      if (!imagePath.test(entry.path) || entry.size > 32 * 1024 ** 2) return assetPath(entry.id)
      // Even a non-persistent session reuses decoded image URLs in memory.
      // Never put authenticated files in the shared HTTP cache.
      blob = await this.repo.download(entry, this.controller.signal)
    }
    const current = this.urls.get(id)
    if (current?.hash === entry.hash) return current.url
    const latest = this.entry(id)
    if (!this.active || latest.deleted || latest.hash !== entry.hash) throw new Error('Attachment changed.')
    const safe = /^(?:image\/(?:png|jpeg|gif|webp|avif)|video\/|audio\/)/i.test(blob.type)
    const url = URL.createObjectURL(safe ? blob : blob.slice(0, blob.size, 'application/octet-stream'))
    this.urls.set(id, { hash: entry.hash, url })
    if (current) URL.revokeObjectURL(current.url)
    return url
  }
  private async localIndex() {
    await this.index.refresh(this.entries, () => {
      const texts = new Map<string, string>()
      for (const op of this.data.pending) if (op.text !== undefined) texts.set(op.entityId, op.text)
      if (this.view) texts.set(this.view.id, this.view.text)
      return texts
    })
    return this.index
  }
  // Asks the server while it can be reached. Otherwise the answer has to come
  // from the notes on this device.
  private async ask<T>(route: () => Promise<T>, signal?: AbortSignal) {
    if (!this.online || this.expired) return
    try {
      const result = await route()
      signal?.throwIfAborted()
      return result
    } catch (error) {
      signal?.throwIfAborted()
      this.failed(error)
      if (this.online && !this.expired) throw error
    }
  }
  // The notes with edits that the server doesn't have yet.
  private changed() {
    const ids = new Set(this.data.pending.map((op) => op.entityId))
    if (this.dirty) ids.add(this.dirty.base.id)
    return ids
  }
  // Combines the server's hits with those in notes it has yet to receive.
  private async hits(
    route: () => Promise<Hit[]>,
    local: (index: LocalIndex, entries: Entry[]) => { hits: Hit[]; partial: boolean },
    signal?: AbortSignal,
  ) {
    const hits = await this.ask(route, signal)
    if (!hits) return local(await this.localIndex(), this.entries)
    if (!this.pending) return { hits, partial: false }
    const changed = this.changed()
    const found = local(
      await this.localIndex(),
      this.entries.filter((e) => changed.has(e.id)),
    )
    return { hits: [...found.hits, ...hits.filter((hit) => !changed.has(hit.id))], partial: found.partial }
  }
  private search = (query: string, folder: string, signal?: AbortSignal) =>
    this.hits(
      () => searchNotes(query, folder, signal),
      (index, entries) => index.search(query, folder, entries),
      signal,
    )
  private tagged = (name: string, signal?: AbortSignal) =>
    this.hits(
      () => getTagged(name, signal),
      (index, entries) => index.withTag(name, entries),
      signal,
    )
  private tags = async (signal?: AbortSignal) => {
    const tags = await this.ask(() => getTags(signal), signal)
    if (tags && !this.pending) return { tags: groupTags(tags), partial: false }
    const changed = tags && this.changed()
    const local = (await this.localIndex()).tags(
      changed ? this.entries.filter((e) => changed.has(e.id)) : this.entries,
    )
    return {
      tags: groupTags([...(tags && changed ? withoutNotes(tags, changed) : []), ...local.tags]),
      partial: local.partial,
    }
  }
  private links = async (id: string, signal?: AbortSignal) => {
    if (!this.pending) {
      const links = await this.ask(() => getLinks(id, signal), signal)
      if (links) return links
    }
    const index = await this.localIndex()
    signal?.throwIfAborted()
    return index.links(id, this.entries)
  }
  private recovery() {
    const item = this.data.blocked?.find(
      (b) => b.purged && recoverable(this.data.pending.filter((op) => op.entityId === b.id)),
    )
    if (!item) return
    const save = async () => {
      return this.exclusively(() =>
        this.order(async () => {
          await this.persist()
          const id = crypto.randomUUID()
          const slash = item.path.lastIndexOf('/')
          const folder = slash < 0 ? '' : item.path.slice(0, slash)
          const name = item.path.slice(slash + 1).replace(/\.md$/i, '')
          const path = availableName(this.entries, folder, name + ' (recovered).md')
          validatePath(this.entries, path, 'note')
          await this.repo.recover(item.id, id, path)
          await this.reload()
          this.channel?.postMessage('write')
          this.planSync()
          return this.entry(id)
        }),
      )
    }
    return { path: item.path, save }
  }
  private exportPending = async () => {
    await this.serial
    await saveExport(this.repo, this.data, this.dirty && this.view ? this.view : undefined)
  }
  // Signing out removes everything from this device, so all of it has to be on
  // the server while there is still a session to send it with.
  private signOut = async () => {
    await this.sync()
    if (this.dirty || (await this.repo.snapshot()).pending.length)
      throw new Error('Some changes could not sync. Recover or export them before you sign out.')
    await revokeSession()
    await this.forget()
  }
  private forget = async () => {
    await this.flush()
    await this.order(async () => {
      if (this.dirty) throw new Error('Changes are pending. Sync before forgetting this device.')
      // A download that ends now would put its file back.
      this.offline.stop()
      await this.repo.clear()
      this.forgotten = true
    })
    this.channel?.postMessage('forget')
    this.stop()
  }

  readonly actions: VaultActions = {
    setAI: this.setAI,
    open: this.open,
    read: this.read,
    flush: this.flush,
    sync: this.sync,
    edit: this.edit,
    editOther: this.editOther,
    move: this.move,
    create: this.create,
    restore: this.restore,
    trash: this.trash,
    upload: this.upload,
    thread: this.thread,
    deleteThread: this.deleteThread,
    assetURL: this.assetURL,
    links: this.links,
    search: this.search,
    tags: this.tags,
    tagged: this.tagged,
    exportPending: this.exportPending,
    signOut: this.signOut,
    forget: this.forget,
  }
}

export function useVault(session: Session): Vault {
  const [client] = useState(() => new Client(session))
  useEffect(() => client.start(), [client])
  useEffect(() => client.renew(session), [client, session])
  return useSyncExternalStore(client.subscribe, client.snapshot)
}
