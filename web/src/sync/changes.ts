import type { Document, Entry, Operation, Revision, Thread } from '../api'
import { sha256 } from '../lib/sha256'
import { availableName, entryAt, join, placed } from '../vault/paths'
import { validatePath, validateText } from '../vault/validation'
import type { LocalCopy } from './localCopy'
import { mapThreads } from './model'
import type { OpenAsset } from './openAsset'
import type { OpenNote } from './openNote'

/** Every change to the vault other than in the open note or canvas. Each is stored here first. */
export class Changes {
  constructor(
    private readonly copy: LocalCopy,
    private readonly note: OpenNote,
    private readonly asset: OpenAsset,
    private readonly changed: () => void,
  ) {}

  create = (path: string, kind: 'note' | 'folder', text = '', assisted?: boolean) =>
    this.copy.order(() => this.add(path, kind, kind === 'note' ? text : undefined, undefined, assisted))

  upload = async (file: File, folder: string) => {
    const { copy } = this
    if (file.size > copy.session.uploadLimit) throw new Error('File exceeds the upload limit.')
    const note = /\.md$/i.test(file.name)
    const text = note
      ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
      : undefined
    return copy.order(async () => {
      const existing = note ? undefined : await this.duplicate(file, folder)
      if (existing) return existing
      const path = availableName(copy.entries, folder, file.name)
      return this.add(path, note ? 'note' : 'asset', text, note ? undefined : file)
    })
  }

  // The attachment with this name, if it is the same file.
  private async duplicate(file: File, folder: string) {
    const path = join(folder, file.name)
    const existing = entryAt(this.copy.entries, path)
    if (existing?.kind !== 'asset' || (existing.revision && existing.size !== file.size)) return
    const pending = existing.hash ? undefined : await this.copy.repo.blob(existing.id)
    const hash = pending ? await sha256(await pending.blob.arrayBuffer()) : existing.hash
    if (hash && hash === (await sha256(await file.arrayBuffer()))) return existing
  }

  private async add(path: string, kind: Entry['kind'], text?: string, file?: File, assisted?: boolean) {
    path = placed(this.copy.entries, path)
    validatePath(this.copy.entries, path, kind)
    if (text !== undefined) validateText(text)
    await this.parents(path)
    const id = crypto.randomUUID()
    await this.copy.append(
      {
        kind: file ? 'asset' : 'create',
        entityId: id,
        fileKind: kind,
        path,
        text,
        baseRevision: 0,
        assisted,
      },
      file,
    )
    this.changed()
    return this.copy.entry(id)
  }

  // Creates the folders of a path that are missing.
  private async parents(path: string) {
    for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
      const folder = path.slice(0, i)
      if (this.copy.entries.some((e) => !e.deleted && e.path === folder)) continue
      await this.copy.append({
        kind: 'create',
        entityId: crypto.randomUUID(),
        fileKind: 'folder',
        path: folder,
        baseRevision: 0,
      })
    }
  }

  /** Changes a note that is not open, unless it is no longer what the change was made for. */
  editOther = (base: Document, text: string) =>
    this.copy.order(async () => {
      const entry = this.copy.entry(base.id)
      if (
        entry.deleted ||
        entry.kind !== 'note' ||
        entry.path !== base.path ||
        entry.revision !== base.revision ||
        entry.hash !== base.hash ||
        this.note.view?.id === entry.id ||
        this.copy.data.pending.some((op) => op.entityId === entry.id)
      )
        throw new Error('The target note changed. Try again.')
      validateText(text)
      await this.copy.append({
        kind: 'edit',
        entityId: entry.id,
        path: entry.path,
        text,
        baseRevision: base.revision,
        baseText: base.text,
        assisted: true,
      })
      this.changed()
    })

  /**
   * Changes the newest text of a note, and gives the text before and after. The note can be
   * open, and can have changes that are not sent yet. An error in `change` leaves it as it is.
   */
  editNote = async (id: string, change: (text: string) => string, assisted?: boolean) => {
    const { copy, note } = this
    const read = await note.read(id)
    return copy.order(async () => {
      await note.persist()
      const open = note.view?.id === id ? note.view : undefined
      const base = open ?? (await note.latest(read))
      if (!base || copy.entry(id).deleted) throw new Error('This note is in the trash.')
      const text = change(base.text)
      const result = { before: base.text, after: text }
      if (text === base.text) return result
      validateText(text)
      if (open) note.edit(id, text, assisted)
      else {
        const { path, revision: baseRevision, parentOpId } = base
        const baseText = parentOpId ? undefined : base.text
        await copy.append({
          kind: 'edit',
          entityId: id,
          path,
          text,
          baseRevision,
          parentOpId,
          baseText,
          assisted,
        })
        this.changed()
      }
      return result
    })
  }

  // What was changed before has to come before.
  private async persist() {
    await this.note.persist()
    await this.asset.persist()
  }

  move = (id: string, path: string, assisted?: boolean) =>
    this.copy.order(async () => {
      await this.persist()
      const entry = this.copy.entry(id)
      if (path === entry.path) return
      validatePath(this.copy.entries, path, entry.kind, id)
      await this.parents(path)
      await this.record(entry, { kind: 'move', path, assisted })
    })

  trash = (id: string) =>
    this.copy.order(async () => {
      await this.persist()
      await this.record(this.copy.entry(id), { kind: 'trash' })
    })

  /** Takes a file out of the trash, or goes back to an earlier version of it. */
  restore = async (id: string, version?: Revision, assisted?: boolean) => {
    if (version && version.id !== id) throw new Error('This version belongs to a different file.')
    const text = version?.kind === 'note' ? (version.text ?? '') : undefined
    return this.copy.order(async () => {
      await this.persist()
      const change = { kind: 'restore', restoreRevision: version?.revision, text, assisted } as const
      await this.record(this.copy.entry(id), change)
    })
  }

  private async record(
    entry: Entry,
    change: Pick<Operation, 'path' | 'restoreRevision' | 'text' | 'assisted'> & {
      kind: 'move' | 'trash' | 'restore'
    },
  ) {
    const op = await this.copy.append({
      ...change,
      entityId: entry.id,
      baseRevision: entry.revision,
      parentOpId: this.copy.lastChange(entry.id)?.opId,
    })
    if (change.text !== undefined) this.note.replace(entry, change.text, op.opId)
    this.changed()
  }

  deleteThread = (thread: Thread) => this.thread(thread, undefined, true)

  thread = async (thread: Thread, editMessageId?: string, deleteThread?: boolean) => {
    const { copy, note } = this
    const id = thread.documentId
    if (!deleteThread && note.reattach(thread)) this.changed()
    const original = await note.read(id)
    await copy.order(async () => {
      await note.persist()
      const base = note.view?.id === id ? note.base! : original
      const [mapped] = mapThreads([thread], original.text, base.text)
      const previous = base.threads.find((t) => t.id === thread.id)
      if (
        !deleteThread &&
        (!previous ||
          mapped.status === 'open' ||
          (mapped.status === 'resolved' && mapped.quote !== previous.quote)) &&
        (!mapped.quote || base.text.slice(mapped.from, mapped.to) !== mapped.quote)
      )
        throw new Error('The passage changed. Select it again before commenting.')
      const last = copy.data.pending.findLast((op) => op.entityId === id)
      const parentOpId = last?.kind === 'thread' && last.baseText === base.text ? last.opId : base.parentOpId
      await copy.append({
        kind: 'thread',
        entityId: id,
        thread: mapped,
        editMessageId,
        deleteThread,
        baseRevision: base.revision,
        parentOpId,
        baseText: base.text,
      })
      note.annotate(mapped, base.text, { editMessageId, deleteThread })
      this.changed()
    })
  }
}
