import type { Document, Entry, Thread } from '../api'
import { validateText } from '../vault/validation'
import type { Health } from './health'
import type { LocalCopy } from './localCopy'
import { mapThreads, rebaseDraft, refresh, withThread, type View } from './model'
import type { NoteReader } from './noteReader'
import type { Unstored } from './safetyCopy'

interface Events {
  changed: () => void
  /** The owner typed something, which is not saved yet. */
  typed: () => void
}

const edit = ({ id, path }: View, text: string, base: View) => ({
  kind: 'edit' as const,
  entityId: id,
  path,
  text,
  baseRevision: base.revision,
  parentOpId: base.parentOpId,
  baseText: base.parentOpId ? undefined : base.text,
})

/** The note on the page, with every keystroke, and its way into the local copy. */
export class OpenNote {
  view: View | null = null
  // What was typed since the last save: the state it started from, and when. It is
  // assisted if the assistant wrote any of it.
  private draft?: { base: View; at: string; opId: string; assisted?: boolean }
  private turn = 0
  private timer?: number
  private deadline?: number

  constructor(
    private readonly copy: LocalCopy,
    private readonly health: Health,
    private readonly reader: NoteReader,
    private readonly events: Events,
  ) {}

  get unsaved() {
    return !!this.draft
  }

  /** The state that the next change to the open note builds on. */
  get base() {
    return this.draft?.base ?? this.view
  }

  stop() {
    clearTimeout(this.timer)
    clearTimeout(this.deadline)
    this.deadline = undefined
  }

  /** The open note as it is on the page, or any other as it is stored. */
  read = async (id: string): Promise<View> => (this.view?.id === id ? this.view : this.reader.read(id))

  open = async (id: string | null) => {
    const { copy } = this
    const turn = ++this.turn
    if (id === (this.view?.id ?? null)) return true
    await copy.load()
    if (turn !== this.turn) return false
    const entry = id && copy.entries.find((e) => e.id === id)
    // Keep the old buffer editable during I/O. Commit the switch only once
    // the destination is ready and any intervening keystrokes are durable.
    const read = entry && !entry.deleted && entry.kind === 'note' ? await this.reader.read(entry.id) : null
    return copy.order(async () => {
      let next: View | null
      do {
        await this.persist()
        next = read && (await this.latest(read))
      } while (turn === this.turn && this.draft)
      if (turn !== this.turn) return false
      this.view = next
      this.events.changed()
      return true
    })
  }

  /** A note with what was stored since it was read. A sync can bring a newer version meanwhile. */
  async latest(view: View) {
    const stored = await this.copy.repo.document(view.id)
    const entry = this.copy.entries.find((e) => e.id === view.id)
    return entry ? refresh(view, entry, stored, this.copy.data.pending) : null
  }

  edit = (id: string, text: string, assisted?: boolean) => {
    const doc = this.view
    if (doc?.id !== id || doc.text === text) return
    this.draft = {
      base: this.draft?.base ?? doc,
      at: new Date().toISOString(),
      opId: crypto.randomUUID(),
      assisted: assisted || this.draft?.assisted || undefined,
    }
    this.view = { ...doc, text, threads: mapThreads(doc.threads, doc.text, text) }
    this.events.changed()
    clearTimeout(this.timer)
    this.timer = setTimeout(this.save, 140)
    this.deadline ??= setTimeout(this.save, 850)
    this.events.typed()
  }

  save = () => {
    void this.flush().catch(this.health.notSaved)
  }

  flush = () => this.copy.order(this.persist)

  /** Stores what was typed. Call it inside the order of local work. */
  persist = async () => {
    this.stop()
    const { view, draft } = this
    if (!view || !draft) return
    try {
      validateText(view.text)
    } catch (error) {
      this.health.notSaved(error)
      throw error
    }
    const op = await this.copy.append(
      { ...edit(view, view.text, draft.base), assisted: draft.assisted },
      undefined,
      draft.at,
      draft.opId,
    )
    // A keystroke can arrive while IndexedDB commits. Advance that draft's
    // parent, never replace it with the snapshot we just saved.
    const saved = { ...view, parentOpId: op.opId }
    if (this.draft === draft) {
      this.draft = undefined
      this.view = saved
    } else if (this.draft) this.draft.base = saved
    this.health.saved()
    this.events.changed()
  }

  /**
   * What is not stored yet, in this order. `typed` is the text with what a field holds that
   * stays open.
   */
  unstored(typed?: string): Unstored[] {
    const { view, draft } = this
    if (!view) return []
    const changes: Unstored[] = []
    let base = view
    if (draft) {
      const { at: editedAt, opId, assisted } = draft
      changes.push({ ...edit(view, view.text, draft.base), editedAt, opId, assisted })
      base = { ...view, parentOpId: opId }
    }
    if (typed !== undefined && typed !== view.text)
      changes.push({
        ...edit(view, typed, base),
        editedAt: new Date().toISOString(),
        opId: crypto.randomUUID(),
      })
    return changes
  }

  /** Shows an earlier version of the note that was just stored as its new text. */
  replace(entry: Entry, text: string, parentOpId: string) {
    if (this.view?.id !== entry.id || this.draft) return
    this.view = { ...entry, text, threads: mapThreads(this.view.threads, this.view.text, text), parentOpId }
  }

  /** Shows a change to a comment that was just stored for another state of the text. */
  annotate(thread: Thread, text: string, change: Parameters<typeof withThread>[2]) {
    if (this.view?.id !== thread.documentId) return
    const [visible] = mapThreads([thread], text, this.view.text)
    this.view = { ...this.view, threads: withThread(this.view.threads, visible, change) }
  }

  /**
   * Shows a comment at its new passage before that is stored. An edit that changed the
   * passage took it away just now, and without this its mark would blink.
   */
  reattach(thread: Thread) {
    const { view } = this
    if (view?.id !== thread.documentId || thread.status !== 'open') return false
    const lost = view.threads.some(({ id, status }) => id === thread.id && status === 'detached')
    if (!lost || view.text.slice(thread.from, thread.to) !== thread.quote) return false
    this.annotate(thread, view.text, {})
    return true
  }

  /** Follows the note to its new place after it or a folder around it moved. */
  relocate() {
    const entry = this.copy.entries.find((e) => e.id === this.view?.id)
    if (this.view && entry) this.view = { ...this.view, path: entry.path, deleted: entry.deleted }
  }

  /** Takes over what a sync or another tab stored, and keeps what was typed since. */
  update(stored: Document | undefined) {
    const { view, draft } = this
    if (!view) return
    const { entries, data } = this.copy
    const entry = entries.find((e) => e.id === view.id)
    if (!entry) {
      if (!draft) this.view = null
      return
    }
    if (!draft) {
      this.view = refresh(view, entry, stored, data.pending)
      return
    }
    this.view = { ...view, path: entry.path }
    const sent = draft.base.parentOpId && !data.pending.some((op) => op.entityId === view.id)
    if (!stored || entry.deleted || !sent) return
    const text = rebaseDraft(draft.base.text, view.text, stored.text)
    if (text === undefined) return
    draft.base = stored
    this.view = { ...stored, path: entry.path, text, threads: mapThreads(stored.threads, stored.text, text) }
  }
}
