import { vi } from 'vitest'
import type {
  Document,
  Entry,
  FoldsChange,
  KeptFold,
  KeptSize,
  KeptState,
  Operation,
  Receipt,
  SizesChange,
  StateChanges,
  SyncFailure,
} from '../api'
import { sha256 } from '../lib/sha256'
import type { Session } from '../session/session'
import { exchangeState } from './appState'
import type { Draft } from './storage'

// What the tests of this folder share: a session, a note, and a server that
// keeps its vault in memory.

export const session = (vaultId: string, trusted = true): Session => ({
  ownerId: 'owner',
  vaultId,
  deviceId: 'device',
  vaultName: 'Vault',
  trusted,
  ai: {
    configured: false,
    endpoint: '',
    model: '',
    models: {},
    imageModel: '',
    imageModels: [],
    voiceModel: '',
    wordsModel: '',
  },
  theme: 'system',
  vimMode: false,
  assets: '',
  uploadLimit: 1e9,
  serverTime: '2026-01-01T00:00:00Z',
})

export const entry: Entry = {
  id: 'n',
  kind: 'note',
  revision: 1,
  size: 5,
  hash: 'a',
  path: 'A.md',
  editedAt: '2025-12-01T00:00:00Z',
}
export const base: Document = { ...entry, text: 'start', threads: [] }
/** What the server has at the first sync. */
export const head = { cursor: 1, offset: 80, entries: [entry] }
export const edit: Draft = {
  kind: 'edit',
  opId: 'op-1',
  deviceId: 'device',
  entityId: 'n',
  baseRevision: 1,
  text: 'one',
  baseText: 'start',
  editedAt: '2026-01-01T00:00:00Z',
}

/** A promise that the test settles. */
export function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** A tab that the browser froze: it keeps its lock and never answers. Fails once it loses the lock. */
export function freeze(name: string) {
  const asleep = navigator.locks.request(name, () => new Promise(() => {}))
  asleep.catch(() => {})
  return asleep
}

type Answer = Response | undefined | Promise<Response | undefined>

// The same content has the same hash.
const hashOf = (text: string) => `#${text}`

/** Answers fetch like the Go server does, as far as the sync client can tell. */
export class FakeServer {
  cursor = 0
  readonly files = new Map<string, Document>()
  /** The path of every request, in order. */
  readonly requests: string[] = []
  /** When other devices make their changes. */
  now = '2026-01-01T00:00:00Z'
  /** The operations it has stored, in order. */
  readonly stored: Operation[] = []
  /** The sizes of blocks, each as it was changed last. */
  sizes: (KeptSize & { cursor: number })[] = []
  sizeCursor = 0
  /** What is collapsed, each section as it was changed last. */
  folds: (KeptFold & { cursor: number })[] = []
  foldCursor = 0
  /** How the app was left, each part as it was changed last. */
  state: (KeptState & { cursor: number })[] = []
  stateCursor = 0
  /** Whether this browser signed out. */
  ended = false
  /** Answers a request instead of the vault, unless it returns nothing. */
  intercept: (path: string, init: RequestInit) => Answer = () => undefined
  private readonly receipts: Receipt[] = []

  constructor(
    readonly session: Session,
    notes: Record<string, string> = {},
  ) {
    for (const [path, text] of Object.entries(notes)) this.write(path, text)
    vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
      this.requests.push(path)
      init.signal?.throwIfAborted()
      const answer = (await this.intercept(path, init)) ?? (await this.answer(path, init))
      init.signal?.throwIfAborted()
      return answer
    })
  }

  /** A change made by another device. The ID of a file is its first path. */
  write(path: string, text: string, id = path, kind: Entry['kind'] = 'note') {
    const revision = (this.files.get(id)?.revision ?? 0) + 1
    this.save({
      id,
      path,
      kind,
      text,
      threads: [],
      revision,
      size: text.length,
      hash: hashOf(text),
      editedAt: this.now,
    })
  }
  attach(path: string, bytes = 'bytes') {
    this.write(path, bytes, path, 'asset')
  }
  /** Deletes a file for good, which also makes older cursors useless. */
  purge(id: string) {
    this.files.delete(id)
    this.receipts.length = 0
    this.cursor++
  }
  /** A size that another device chose, moved or took away. */
  resize(...changes: KeptSize[]) {
    for (const one of changes) {
      const old = this.sizes.find(({ entry, id }) => entry === one.entry && id === one.id)
      this.sizes = this.sizes.filter((other) => other !== old)
      this.sizes.push({ ...one, size: one.size ?? (one.place && old?.size), cursor: ++this.sizeCursor })
    }
  }
  /** Collapses or opens sections on another device. */
  fold(...changes: KeptFold[]) {
    for (const one of changes) {
      const old = this.folds.find(({ entry, section }) => entry === one.entry && section === one.section)
      if (one.turned === !!old?.turned) continue
      this.folds = [...this.folds.filter((other) => other !== old), { ...one, cursor: ++this.foldCursor }]
    }
  }
  /** Changes something about the app on another device. */
  leave(...changes: KeptState[]) {
    for (const { name, entry, value } of changes) {
      const old = this.state.find((one) => one.name === name && one.entry === entry)
      if (old && old.value === value) continue
      const others = this.state.filter((other) => other !== old)
      this.state = [...others, { name, entry, value, cursor: ++this.stateCursor }]
    }
  }
  private save(file: Document, opId = '') {
    this.files.set(file.id, file)
    this.receipts.push({ ...file, cursor: ++this.cursor, opId })
  }

  /** Stores operations whose answer gets lost on the way. */
  receive(operations: Operation[]) {
    for (const op of operations) this.apply(op)
  }

  // The content of an attachment comes beside its operation.
  private apply(op: Operation, content?: Pick<Document, 'text' | 'hash'>): Receipt | SyncFailure {
    const known = this.receipts.find((receipt) => receipt.opId === op.opId)
    if (known) return known
    const file = this.files.get(op.entityId)
    if (!file && op.kind !== 'create' && op.kind !== 'asset')
      return { error: 'Item permanently deleted', failedOpId: op.opId, purged: true, receipts: [] }
    const revision = (file?.revision ?? 0) + 1
    const text = content?.text ?? op.text ?? file?.text ?? ''
    this.stored.push(op)
    this.save(
      {
        id: op.entityId,
        kind: file?.kind ?? op.fileKind!,
        path: op.path ?? file!.path,
        deleted: op.kind === 'trash',
        threads: file?.threads ?? [],
        text,
        revision,
        size: text.length,
        hash: hashOf(text),
        editedAt: op.text === undefined && !content && file ? file.editedAt : op.editedAt,
        deletedAt: op.kind === 'trash' ? op.editedAt : undefined,
        ...content,
      },
      op.opId,
    )
    return this.receipts.at(-1)!
  }

  private async answer(path: string, init: RequestInit) {
    const { pathname, searchParams } = new URL(path, 'http://folio.test')
    if (pathname === '/api/session') {
      if (init.method === 'DELETE') {
        this.ended = true
        return Response.json({ ok: true })
      }
      return Response.json({ ...this.session, serverTime: new Date().toISOString() })
    }
    if (pathname === '/api/tree')
      return Response.json({ cursor: this.cursor, entries: [...this.files.values()].map(entryOf) })
    if (pathname === '/api/changes') {
      const after = Number(searchParams.get('after'))
      const receipts = this.receipts.filter((receipt) => receipt.cursor > after)
      if (receipts.length !== this.cursor - after) return Response.json({ error: 'reset' }, { status: 410 })
      return Response.json({ cursor: this.cursor, receipts })
    }
    if (pathname === '/api/sizes') {
      if (init.method === 'POST') {
        this.resize(...(JSON.parse(init.body as string) as SizesChange).changes)
        return Response.json({ ok: true })
      }
      const asked = Number(searchParams.get('after'))
      const after = asked > this.sizeCursor ? 0 : asked
      const sizes = this.sizes.filter(({ cursor, size }) => cursor > after && (after || size))
      return Response.json({ sizes: sizes.map(({ cursor, ...one }) => one), cursor: this.sizeCursor })
    }
    if (pathname === '/api/folds') {
      if (init.method === 'POST') {
        this.fold(...(JSON.parse(init.body as string) as FoldsChange).changes)
        return Response.json({ ok: true })
      }
      const asked = Number(searchParams.get('after') ?? -1)
      const after = asked > this.foldCursor ? -1 : asked
      const folds = this.folds.filter(({ cursor, turned }) => cursor > after && (after >= 0 || turned))
      return Response.json({ folds: folds.map(({ cursor, ...one }) => one), cursor: this.foldCursor })
    }
    if (pathname === '/api/state') {
      if (init.method === 'POST') {
        this.leave(...(JSON.parse(init.body as string) as StateChanges).changes)
        return Response.json({ ok: true })
      }
      const asked = Number(searchParams.get('after') ?? -1)
      const after = asked > this.stateCursor ? -1 : asked
      const state = this.state.filter(({ cursor, value }) => cursor > after && (after >= 0 || value))
      return Response.json({ state: state.map(({ cursor, ...one }) => one), cursor: this.stateCursor })
    }
    if (pathname === '/api/assets') {
      const form = init.body as FormData
      const text = await (form.get('file') as File).text()
      const operation = JSON.parse(form.get('operation') as string) as Operation
      return Response.json(this.apply(operation, { text, hash: await sha256(text) }))
    }
    if (pathname === '/api/sync') {
      const receipts: Receipt[] = []
      const { operations } = JSON.parse(init.body as string) as { operations: Operation[] }
      // The Go server refuses the whole request for a field that it does not know.
      const messages = operations.flatMap((op) => op.thread?.messages ?? [])
      if (messages.some(({ id, author, text, at, ...rest }) => Object.keys(rest).length))
        return Response.json({ error: 'Invalid request' }, { status: 400 })
      for (const op of operations) {
        const result = this.apply(op)
        if ('failedOpId' in result) return Response.json({ ...result, receipts }, { status: 404 })
        receipts.push(result)
      }
      return Response.json({ cursor: this.cursor, receipts })
    }
    if (pathname === '/api/documents') {
      const { ids } = JSON.parse(init.body as string) as { ids: string[] }
      return Response.json(ids.flatMap((id) => this.files.get(id) ?? []))
    }
    const asset = /^\/api\/assets\/(.+)$/.exec(pathname)
    if (asset) {
      const { hash, text, deleted } = this.files.get(asset[1])!
      if (deleted) return Response.json({ error: 'Not found' }, { status: 404 })
      return new Response(text, { headers: { ETag: `"${hash}"` } })
    }
    const file = /^\/api\/files\/([^/]+)$/.exec(pathname)
    if (file) return Response.json(this.files.get(decodeURIComponent(file[1])))
    throw new Error(`No answer for ${path}`)
  }
}

function entryOf({ text, threads, ...entry }: Document): Entry {
  return entry
}

/** What another device changed about the app reaches this one. */
export async function fromDevice(...changes: KeptState[]) {
  const server = new FakeServer(session('elsewhere'))
  server.leave(...changes)
  // It was here before, so it also hears what was taken away.
  localStorage.setItem('folio.stateCursor.elsewhere', '0')
  await exchangeState('elsewhere', new AbortController().signal)
  vi.unstubAllGlobals()
}

/** The browser's EventSource, driven by a test. */
export class FakeEvents {
  static readonly OPEN = 1
  static readonly CLOSED = 2
  static opened: FakeEvents[] = []
  readyState = 1
  onmessage?: () => void
  private readonly named = new Map<string, (event: { data?: string }) => void>()
  constructor(readonly url: string) {
    FakeEvents.opened.push(this)
  }
  addEventListener(name: string, listener: (event: { data?: string }) => void) {
    this.named.set(name, listener)
  }
  /** Another device changed something. */
  message() {
    this.onmessage?.()
  }
  /** The server sends an event that has a name. */
  send(name: string, data: object) {
    this.named.get(name)?.({ data: JSON.stringify(data) })
  }
  /** The connection broke. The browser connects again by itself, unless the server refused it. */
  fail(refused = false) {
    if (refused) this.readyState = FakeEvents.CLOSED
    this.named.get('error')?.({})
  }
  close() {
    this.readyState = FakeEvents.CLOSED
  }
}
