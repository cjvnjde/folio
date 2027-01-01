import type { Entry } from '../api'
import { sha256 } from '../lib/sha256'
import { decode, encode } from '../lib/text'
import type { Health } from './health'
import type { LocalCopy } from './localCopy'
import type { Unstored } from './safetyCopy'
import type { AssetPage, OpenedAsset } from './types'

interface Events {
  /** Something began or ended to be unsaved. */
  changed: () => void
  /** The owner is done with the file. */
  closed: () => void
}

/** What the page started from: a version of the server, or a change that waits in the queue. */
interface Base {
  hash: string
  revision: number
  parentOpId?: string
  /** Whether the file starts with a byte order mark, without which Excel misreads it. */
  marked: boolean
}

interface Open extends Base {
  id: string
  path: string
  page: AssetPage
  /** The last change that is not saved on this device. */
  draft?: { at: string; opId: string }
}

const version = ({ id, path, revision, parentOpId }: Base & { id: string; path: string }) => ({
  kind: 'asset' as const,
  fileKind: 'asset' as const,
  entityId: id,
  path,
  baseRevision: revision,
  parentOpId,
})

const idle = 300
const longest = 5000

/** The file is larger than the server takes. Only its page can make it smaller. */
class TooLarge extends Error {}

/** An attachment that is open for changes on the page, such as a canvas, and its way into the local copy. */
export class OpenAsset {
  private file?: Open
  private timer?: number
  private deadline?: number

  constructor(
    private readonly copy: LocalCopy,
    private readonly health: Health,
    private readonly sync: () => Promise<void>,
    private readonly events: Events,
  ) {}

  get unsaved() {
    return !!this.file?.draft
  }

  /** What would be lost with this page. */
  get draft() {
    return this.file?.draft && { path: this.relocated(this.file).path, text: this.file.page.read() }
  }

  // It can have moved since it was opened.
  private relocated(file: Open) {
    const entry = this.copy.entries.find((e) => e.id === file.id)
    if (entry) file.path = entry.path
    return file
  }

  stop() {
    clearTimeout(this.timer)
    clearTimeout(this.deadline)
    this.deadline = undefined
  }

  open = async (id: string, page: AssetPage): Promise<OpenedAsset> => {
    const { text, path, base } = await this.read(id)
    const file: Open = { ...base, id, path, page }
    const newest = await this.copy.order(async () => {
      await this.persist()
      // The page before this one can have had a change of it that was not stored yet.
      if (this.copy.entry(id).hash !== base.hash) return false
      this.file = file
      return true
    })
    if (!newest) return this.open(id, page)
    return {
      text,
      changed: () => this.changed(file),
      close: async (gone = false) => {
        try {
          do await this.flush()
          while (this.file === file && file.draft)
        } catch (error) {
          if (gone && error instanceof TooLarge) this.giveUp(file)
          throw error
        }
        if (this.file === file) this.file = undefined
        this.events.closed()
        return file.hash
      },
    }
  }

  // Nothing makes a page smaller that is gone, so its changes can never be saved. If they
  // stayed, no other file could be opened, moved or deleted until the app is loaded again.
  private giveUp(file: Open) {
    if (this.file !== file) return
    this.file = undefined
    this.health.saved()
    this.events.changed()
    this.events.closed()
  }

  // The newest version of a file, and what a change to it builds on.
  private async read(id: string) {
    const { copy, health } = this
    if (copy.entry(id).deleted) throw new Error('Attachment is in the trash.')
    // Files in the server's trash cannot be fetched until the restore lands.
    if (copy.restoring(id) && health.reachable && !(await copy.bytes(copy.entry(id)))) await this.sync()
    const entry: Entry = copy.entry(id)
    const last = copy.lastChange(id)
    const stored = await copy.bytes(entry)
    if (!stored && !health.reachable) throw new Error('Attachment not downloaded on this device.')
    const blob = stored ?? (await copy.repo.download(entry, copy.signal))
    const { text, marked } = decode(await blob.arrayBuffer())
    const base: Base = { hash: entry.hash, revision: entry.revision, parentOpId: last?.opId, marked }
    return { text, path: entry.path, base }
  }

  /** The newest version of a file, also what is not saved yet. */
  text = async (id: string) => (this.file?.id === id ? this.file.page.read() : (await this.read(id)).text)

  /** Changes a file that is not open on the page. */
  edit = async (id: string, change: (text: string) => Promise<string>): Promise<void> => {
    await this.flush()
    const { text, base } = await this.read(id)
    const nextText = await change(text)
    const blob = encode(nextText, base.marked)
    const stored = await this.copy.order(async () => {
      await this.persist()
      // Something else changed it in the meantime.
      if (this.copy.entry(id).hash !== base.hash) return false
      const target = { ...base, id, path: this.copy.entry(id).path }
      await this.append(target, blob)
      if (this.file?.id === id && !this.file.draft) {
        this.file.hash = target.hash
        this.file.parentOpId = target.parentOpId
        this.file.page.show(nextText)
      }
      return true
    })
    if (!stored) return this.edit(id, change)
    this.events.changed()
    this.events.closed()
  }

  private changed(file: Open) {
    if (this.file !== file) return
    const first = !file.draft
    file.draft = { at: new Date().toISOString(), opId: crypto.randomUUID() }
    clearTimeout(this.timer)
    this.timer = setTimeout(this.save, idle)
    this.deadline ??= setTimeout(this.save, longest)
    if (first) this.events.changed()
  }

  save = () => {
    void this.flush().catch(this.health.notSaved)
  }

  flush = () => this.copy.order(this.persist)

  /** Stores what changed. Call it inside the order of local work. */
  persist = async () => {
    this.stop()
    const { file } = this
    if (!file?.draft) return
    const { draft } = file
    await this.append(this.relocated(file), encode(file.page.read(), file.marked), draft)
    // More can have changed in the meantime.
    if (file.draft === draft) file.draft = undefined
    this.health.saved()
    this.events.changed()
  }

  /** What is not stored yet, if the page can keep it and the server would take it. */
  unstored(): Unstored[] {
    const { file } = this
    if (!file?.draft) return []
    const { at: editedAt, opId } = file.draft
    const content = { text: file.page.read(), marked: file.marked, before: file.hash }
    if (content.text.length > this.copy.session.uploadLimit) return []
    return [{ ...version(this.relocated(file)), content, editedAt, opId }]
  }

  private async append(file: Base & { id: string; path: string }, blob: Blob, draft?: Open['draft']) {
    const { copy } = this
    if (blob.size > copy.session.uploadLimit) throw new TooLarge(`${file.path} exceeds the upload limit.`)
    const hash = await sha256(await blob.arrayBuffer())
    if (hash === file.hash) return
    const op = await copy.append(
      { ...version(file), file: { hash, size: blob.size } },
      blob,
      draft?.at,
      draft?.opId,
    )
    file.hash = hash
    file.parentOpId = op.opId
  }

  /** Shows what another device or tab made of the file, unless something here is not saved yet. */
  update() {
    const { file, copy } = this
    const entry = file && copy.entries.find((e) => e.id === file.id)
    if (!entry || file.draft || entry.deleted || entry.hash === file.hash) return
    // Without this, the server still merges what is drawn from here on.
    void this.adopt(file).catch(() => {})
  }

  private async adopt(file: Open) {
    const { text, base } = await this.read(file.id)
    if (this.file !== file || file.draft || this.copy.entry(file.id).hash !== base.hash) return
    Object.assign(file, base)
    file.page.show(text)
  }
}
