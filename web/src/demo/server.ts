import type {
  AppState,
  Document,
  Entry,
  Folds,
  FoldsChange,
  Hit,
  KeptFold,
  KeptSize,
  KeptState,
  NewDictionary,
  Operation,
  Receipt,
  Revision,
  Sizes,
  SizesChange,
  StateChanges,
  SyncFailure,
  WordsChange,
} from '../api'
import { sha256 } from '../lib/sha256'
import type { Session } from '../session/session'
import { LocalIndex, type LocalHits } from '../sync/localIndex'
import { project } from '../sync/model'
import { htmlPath, sheetPath, tablePath, textPath } from '../vault/fileTypes'
import { availableName, basename, dirname } from '../vault/paths'
import { bytes } from '../vault/validation'
import { relink } from './relink'

/** A file of the vault at the start. A picture has an address, and loads when it is shown. */
export type SampleFile = { path: string; editedAt: string } & (
  { text: string } | { url: string; hash: string; size: number }
)

/** An ID that stays the same between visits, so that a link to a sample note works. */
export const sampleId = async (path: string) => (await sha256(path)).slice(0, 32)

/**
 * Stands in for the Go server: it has the vault in the memory of this page, and answers
 * what the app asks for without AI. There is one client, so nothing has to be merged.
 */
export class DemoServer {
  entries: Entry[] = []
  private cursor = 0
  private receipts: Receipt[] = []
  private readonly texts = new Map<string, string>()
  // The content of attachments by its hash, or where to load it.
  private readonly files = new Map<string, Blob | string>()
  // Newest first.
  private readonly versions = new Map<string, Revision[]>()
  // The latest change of each size.
  private readonly sizes = new Map<string, KeptSize & { cursor: number }>()
  private sizeCursor = 0
  private readonly folds = new Map<string, KeptFold & { cursor: number }>()
  private foldCursor = 0
  private readonly state = new Map<string, KeptState & { cursor: number }>()
  private stateCursor = 0
  private readonly dictionaries = new Map<string, NewDictionary>()
  private readonly index = new LocalIndex({
    document: async (id) => this.document(id),
    allDocuments: async () => this.entries.flatMap(({ id }) => this.document(id) ?? []),
  })

  constructor(
    private readonly session: Session,
    private words: string[] = [],
  ) {}

  async fill(files: SampleFile[]) {
    const folders = new Set<string>()
    for (const { path } of files)
      for (let folder = dirname(path); folder; folder = dirname(folder)) folders.add(folder)
    const editedAt = files.map((file) => file.editedAt).sort()[0]
    for (const path of folders) {
      const id = await sampleId(path)
      this.save({ id, path, kind: 'folder', revision: 1, hash: '', size: 0, editedAt })
    }
    for (const file of files) {
      const { path, editedAt } = file
      const kind = path.endsWith('.md') ? 'note' : 'asset'
      const content = 'text' in file ? { hash: await sha256(file.text), size: bytes(file.text) } : file
      const id = await sampleId(path)
      if (!('text' in file)) this.files.set(content.hash, file.url)
      else if (kind === 'note') this.texts.set(id, file.text)
      else this.files.set(content.hash, new Blob([file.text]))
      this.save({ id, path, kind, revision: 1, hash: content.hash, size: content.size, editedAt })
    }
  }

  /** Puts a new state of an entry into the vault, the feed of changes and the history. */
  private save(entry: Entry, op?: Operation) {
    // Like in the answers of the server, where it is missing if it is not so. The history
    // compares it.
    entry = { ...entry, deleted: entry.deleted || undefined }
    const known = this.entries.some(({ id }) => id === entry.id)
    this.entries = known
      ? this.entries.map((old) => (old.id === entry.id ? entry : old))
      : [...this.entries, entry]
    const own = op?.entityId === entry.id ? op : undefined
    this.receipts.push({ ...entry, cursor: ++this.cursor, opId: own?.opId ?? '' })
    const version: Revision = {
      ...entry,
      at: op?.editedAt ?? entry.editedAt!,
      source: 'browser',
      actor: this.session.vaultName,
      branchFrom: own?.restoreRevision,
      text: this.texts.get(entry.id),
    }
    this.versions.set(entry.id, [version, ...(this.versions.get(entry.id) ?? [])])
  }

  /** Makes one change, and what follows from it for other files. */
  async apply(op: Operation, file?: Blob): Promise<Receipt | SyncFailure> {
    const before = this.entries
    const old = before.find(({ id }) => id === op.entityId)
    if (!old && op.kind !== 'create' && op.kind !== 'asset')
      return { error: 'Item permanently deleted', failedOpId: op.opId, purged: true, receipts: [] }

    let content: { hash: string; size: number } | undefined
    if (file) {
      content = { hash: await sha256(await file.arrayBuffer()), size: file.size }
      this.files.set(content.hash, file)
    } else if (old?.kind === 'asset' && op.restoreRevision)
      content = this.versions.get(old.id)?.find(({ revision }) => revision === op.restoreRevision)
    const after = this.settle(op, project({ entries: before, pending: [{ ...op, file: content }] }))

    const paths = new Map(before.map(({ id, path }) => [id, path]))
    const texts = new Map<string, string>()
    if (op.text !== undefined || (op.kind === 'create' && op.fileKind === 'note'))
      texts.set(op.entityId, op.text ?? '')
    if (after.some(({ id, path }) => paths.has(id) && paths.get(id) !== path))
      for (const { id, path, kind, deleted } of after) {
        if (kind !== 'note' || deleted) continue
        const text = texts.get(id) ?? this.texts.get(id)!
        const linked = relink(text, paths.get(id) ?? path, path, before, after)
        if (linked !== text) texts.set(id, linked)
      }

    const hashes = new Map<string, string>()
    for (const [id, text] of texts) hashes.set(id, await sha256(text))
    const known = new Set(before)
    for (const entry of after) {
      const text = texts.get(entry.id)
      if (known.has(entry) && text === undefined) continue
      const revision = entry.revision + 1
      if (text === undefined) this.save({ ...entry, revision }, op)
      else {
        this.texts.set(entry.id, text)
        this.save({ ...entry, revision, hash: hashes.get(entry.id)!, size: bytes(text) }, op)
      }
    }
    return this.receipts.findLast(({ opId }) => opId === op.opId)!
  }

  /** Gives the changed file a free name, and every file the folders around it. */
  private settle({ entityId, editedAt }: Operation, entries: Entry[]) {
    const changed = entries.find(({ id }) => id === entityId)!
    const others = entries.filter((entry) => entry !== changed)
    if (!changed.deleted && changed.kind !== 'folder') {
      const path = availableName(others, dirname(changed.path), basename(changed.path))
      if (path !== changed.path) entries = [...others, { ...changed, path }]
    }
    if (changed.deleted) return entries
    for (let path = dirname(changed.path); path; path = dirname(path)) {
      const here = entries.filter((entry) => entry.kind === 'folder' && entry.path === path)
      if (here.some(({ deleted }) => !deleted)) continue
      const folder = here[0]
        ? { ...here[0], deleted: undefined, deletedAt: undefined, trashGroup: undefined }
        : { id: crypto.randomUUID(), path, kind: 'folder' as const, revision: 0, hash: '', size: 0, editedAt }
      entries = [...entries.filter((entry) => entry !== here[0]), folder]
    }
    return entries
  }

  private clearTrash() {
    for (const { id, deleted } of this.entries) {
      if (!deleted) continue
      this.texts.delete(id)
      this.versions.delete(id)
    }
    this.entries = this.entries.filter(({ deleted }) => !deleted)
    // The feed can't tell that something is gone, so the app has to read the whole tree.
    this.receipts = []
    this.cursor++
  }

  private document(id: string): Document | undefined {
    const entry = this.entries.find((entry) => entry.id === id)
    const text = this.texts.get(id)
    return entry && text !== undefined ? { ...entry, text, threads: [] } : undefined
  }

  /** What is in an attachment. */
  private async content({ hash }: Entry) {
    const content = this.files.get(hash)
    return typeof content === 'string' ? (await fetch(content)).blob() : content
  }

  /** A version of an attachment has its text too, if it is a text file. */
  private async withText(version: Revision): Promise<Revision> {
    const { kind, path } = version
    if (kind !== 'asset' || ![textPath, tablePath, htmlPath, sheetPath].some((type) => type.test(path)))
      return version
    return { ...version, text: await (await this.content(version))?.text() }
  }

  private async find(look: (index: LocalIndex) => Promise<LocalHits>): Promise<Hit[]> {
    await this.index.refresh(this.entries, () => new Map())
    const { hits, loose = [] } = await look(this.index)
    return [...hits, ...loose]
  }

  /** Answers a request to the API. What only a real server can do is not there. */
  async answer(path: string, { method = 'GET', body }: RequestInit = {}): Promise<Response> {
    const { pathname, searchParams } = new URL(path, location.origin)
    const [, , route, ...rest] = pathname.split('/').map(decodeURIComponent)
    const [id, part] = rest
    const missing = () => Response.json({ error: 'The demo has no server for this.' }, { status: 404 })

    switch (`${method} ${route}`) {
      case 'GET session':
        return Response.json({ ...this.session, serverTime: new Date().toISOString() })
      case 'GET tree':
        return Response.json({ cursor: this.cursor, entries: this.entries })
      case 'GET changes': {
        const after = Number(searchParams.get('after'))
        const receipts = this.receipts.filter(({ cursor }) => cursor > after)
        if (receipts.length !== this.cursor - after)
          return Response.json({ error: 'Read the tree again.' }, { status: 410 })
        return Response.json({ cursor: this.cursor, receipts })
      }
      case 'POST documents': {
        const { ids } = JSON.parse(body as string) as { ids: string[] }
        return Response.json(ids.flatMap((id) => this.document(id) ?? []))
      }
      case 'GET files': {
        if (part === 'history') {
          const before = Number(searchParams.get('before')) || Infinity
          const rows = (this.versions.get(id) ?? []).filter(({ revision }) => revision < before)
          return Response.json(await Promise.all(rows.map((row) => this.withText(row))))
        }
        if (part === 'links')
          return Response.json({
            inbound: await this.find((index) => index.links(id, this.entries, this.entries)),
            outbound: [],
          })
        const document = part ? undefined : this.document(id)
        return document ? Response.json(document) : missing()
      }
      case 'GET search': {
        const [query, folder] = ['q', 'folder'].map((name) => searchParams.get(name) ?? '')
        return Response.json(await this.find((index) => index.search(query, folder, this.entries)))
      }
      case 'GET tags': {
        if (id) return Response.json(await this.find((index) => index.withTag(rest.join('/'), this.entries)))
        await this.index.refresh(this.entries, () => new Map())
        return Response.json((await this.index.tags(this.entries)).tags)
      }
      case 'POST sync': {
        const { operations } = JSON.parse(body as string) as { operations: Operation[] }
        const receipts: Receipt[] = []
        for (const op of operations) {
          const result = await this.apply(op)
          if ('failedOpId' in result) return Response.json({ ...result, receipts }, { status: 404 })
          receipts.push(result)
        }
        return Response.json({ cursor: this.cursor, receipts })
      }
      case 'POST assets': {
        const form = body as FormData
        const operation = JSON.parse(form.get('operation') as string) as Operation
        return Response.json(await this.apply(operation, form.get('file') as File))
      }
      case 'GET assets': {
        const revision = Number(searchParams.get('revision'))
        const entry = revision
          ? this.versions.get(id)?.find((version) => version.revision === revision)
          : this.entries.find((entry) => entry.id === id && !entry.deleted)
        const file = entry && (await this.content(entry))
        return file ? new Response(file, { headers: { ETag: `"${entry.hash}"` } }) : missing()
      }
      case 'POST sizes': {
        const { changes } = JSON.parse(body as string) as SizesChange
        for (const one of changes) {
          const key = `${one.entry}/${one.id}`
          const size = one.size ?? (one.place && this.sizes.get(key)?.size)
          this.sizes.set(key, { ...one, size, cursor: ++this.sizeCursor })
        }
        return Response.json({ ok: true })
      }
      case 'GET sizes': {
        const after = Number(searchParams.get('after'))
        const sizes = [...this.sizes.values()]
          .filter(({ cursor }) => cursor > after)
          .sort((a, b) => a.cursor - b.cursor)
          .map(({ cursor: _cursor, ...one }) => one)
        return Response.json({ sizes, cursor: this.sizeCursor } satisfies Sizes)
      }
      case 'POST folds': {
        const { changes } = JSON.parse(body as string) as FoldsChange
        for (const one of changes)
          this.folds.set(`${one.entry}/${one.section}`, { ...one, cursor: ++this.foldCursor })
        return Response.json({ ok: true })
      }
      case 'GET folds': {
        const after = Number(searchParams.get('after'))
        const folds = [...this.folds.values()]
          .filter(({ cursor }) => cursor > after)
          .sort((a, b) => a.cursor - b.cursor)
          .map(({ cursor: _cursor, ...one }) => one)
        return Response.json({ folds, cursor: this.foldCursor } satisfies Folds)
      }
      case 'POST state': {
        const { changes } = JSON.parse(body as string) as StateChanges
        for (const { name, entry, value } of changes)
          this.state.set(`${name}:${entry}`, { name, entry, value, cursor: ++this.stateCursor })
        return Response.json({ ok: true })
      }
      case 'GET state': {
        const after = Number(searchParams.get('after'))
        const state = [...this.state.values()]
          .filter(({ cursor }) => cursor > after)
          .sort((a, b) => a.cursor - b.cursor)
          .map(({ cursor: _cursor, ...one }) => one)
        return Response.json({ state, cursor: this.stateCursor } satisfies AppState)
      }
      case 'POST words': {
        const { add = [], remove = [] } = JSON.parse(body as string) as WordsChange
        this.words = [...new Set([...this.words, ...add])].filter((word) => !remove.includes(word)).sort()
        return Response.json({ words: this.words })
      }
      case 'GET words':
        return Response.json({ words: this.words })
      case 'POST dictionaries': {
        const added = JSON.parse(body as string) as NewDictionary
        const id = await sampleId(added.rules + added.words)
        this.dictionaries.set(id, added)
        return Response.json({ id, name: added.name })
      }
      case 'GET dictionaries': {
        if (!id) return Response.json([...this.dictionaries].map(([id, { name }]) => ({ id, name })))
        const { rules, words } = this.dictionaries.get(id) ?? {}
        return rules ? Response.json({ rules, words }) : missing()
      }
      case 'DELETE dictionaries':
        this.dictionaries.delete(id)
        return Response.json({ ok: true })
      case 'DELETE trash':
        this.clearTrash()
        return Response.json({ ok: true })
      default:
        return missing()
    }
  }
}
