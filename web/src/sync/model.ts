import { diff, type Change } from '@codemirror/merge'
import type { Document, Entry, Operation, Thread } from '../api'
import type { Snapshot } from './storage'
import { editTime } from '../vault/dates'
import { bytes } from '../vault/validation'

/** When a change was made, by the clock of the server. */
const madeAt = ({ editedAt, clockOffsetMs = 0 }: Operation) =>
  clockOffsetMs ? new Date(Date.parse(editedAt) + clockOffsetMs).toISOString() : editedAt

// Overlay local intent on the last compared manifest. Acknowledging one
// operation never reverts the path, deletion state, or draft of a later one.
export function project({ entries, pending }: Pick<Snapshot, 'entries' | 'pending'>): Entry[] {
  if (!pending.length) return entries
  const tree = new Map(entries.map((e) => [e.id, e]))
  for (const op of pending) {
    const id = op.entityId
    const entry = tree.get(id)
    if (op.kind === 'create' || (op.kind === 'asset' && (!op.file || !entry))) {
      tree.set(id, {
        id,
        path: op.path!,
        kind: op.fileKind!,
        revision: 0,
        size: op.file?.size ?? (op.text ? bytes(op.text) : 0),
        hash: op.file?.hash ?? '',
        editedAt: madeAt(op),
      })
    } else if (entry && op.kind !== 'thread') {
      const path = op.kind === 'move' ? op.path! : entry.path
      const deleted = op.kind === 'trash'
      const trashGroup = deleted ? op.opId : undefined
      const deletedAt = deleted ? madeAt(op) : undefined
      const rewritten = op.text !== undefined || op.file || op.restoreRevision
      const editedAt = rewritten && editTime(entry) < Date.parse(madeAt(op)) ? madeAt(op) : entry.editedAt
      // The server measures a new picture. Until then, it is as large as what this device draws.
      const content = op.file
        ? { hash: op.file.hash, size: op.file.size, width: undefined, height: undefined }
        : op.text !== undefined && { size: bytes(op.text) }
      tree.set(id, { ...entry, path, deleted, trashGroup, deletedAt, editedAt, ...content })
      if (entry.kind !== 'folder') continue
      for (const child of tree.values()) {
        if (!child.path.startsWith(entry.path + '/')) continue
        // A replacement folder can occupy a deleted folder's path. Only
        // project the original group when restoring or replaying a trash.
        if (entry.deleted) {
          if (!entry.trashGroup || !child.deleted || child.trashGroup !== entry.trashGroup) continue
        } else if (child.deleted) continue
        tree.set(child.id, {
          ...child,
          path: path + child.path.slice(entry.path.length),
          deleted,
          trashGroup,
          deletedAt,
        })
      }
    }
  }
  return [...tree.values()]
}

// "Not deleted" can be written as false or be left out.
function sameEntry(a: Entry, b: Entry) {
  for (const key in { ...a, ...b })
    if ((a[key as keyof Entry] || undefined) !== (b[key as keyof Entry] || undefined)) return false
  return true
}

/**
 * The entries as they are now, with the object of before for each that did not change, and
 * the list of before if none did. Whoever shows them can skip what is still the same object.
 */
export function keepSame(before: Entry[], now: Entry[]) {
  const known = new Map(before.map((entry) => [entry.id, entry]))
  const entries = now.map((entry) => {
    const old = known.get(entry.id)
    return old && sameEntry(old, entry) ? old : entry
  })
  const same = entries.length === before.length && entries.every((entry, i) => entry === before[i])
  return same ? before : entries
}

// Whether two states of one file have the same content. A new upload has no
// hash until the server stores it, unchanged, as the file's first revision.
export function sameContent(a: Pick<Entry, 'hash' | 'revision'>, b: Pick<Entry, 'hash' | 'revision'>) {
  return a.hash === b.hash || (!a.hash !== !b.hash && a.revision + b.revision === 1)
}

/** Finds the passage of a thread in a text by its words and those around it, or gives -1. */
export function locate(thread: Thread, text: string) {
  const { quote, prefix, suffix } = thread
  if (!quote) return -1
  let selected = -1,
    best = -1
  for (let pos = text.indexOf(quote); pos >= 0; pos = text.indexOf(quote, pos + 1)) {
    let left = 0,
      right = 0
    while (left < prefix.length && prefix[prefix.length - left - 1] === text[pos - left - 1]) left++
    while (right < suffix.length && suffix[right] === text[pos + quote.length + right]) right++
    const score = left + right
    if (score > best) {
      selected = pos
      best = score
    } else if (score === best) selected = -1
  }
  return selected
}

// Where a passage of the new text was before the changes, or -1 when they touch it.
function origin(changes: readonly Change[], from: number, to: number) {
  let offset = 0
  for (const change of changes) {
    if (change.fromB >= to) break
    if (change.toB > from) return -1
    offset = change.toA - change.toB
  }
  return from + offset
}

/**
 * Moves threads along with their passages. One whose passage changed is
 * detached, unless the passage only went somewhere else. Another copy of the
 * same words was there before and is not that passage. The server decides the
 * same way, see Reanchor in internal/merge.
 */
export function mapThreads(threads: Thread[], before: string, after: string) {
  if (!threads.length || before === after) return threads
  const changes = diff(before, after, { scanLimit: 500, timeout: 35 })
  return threads.map((thread) => {
    if (thread.status === 'detached') return thread
    let offset = 0,
      touched = false
    for (const change of changes) {
      if (change.toA <= thread.from) offset = change.toB - change.toA
      else if (change.fromA < thread.to) touched = true
      else break
    }
    let from = thread.from + offset
    if (touched || after.slice(from, from + thread.quote.length) !== thread.quote) {
      from = locate(thread, after)
      const old = origin(changes, from, from + thread.quote.length)
      if (from >= 0 && old >= 0 && old !== thread.from) from = -1
    }
    if (from < 0) return thread.status === 'resolved' ? thread : { ...thread, status: 'detached' as const }
    return from === thread.from ? thread : { ...thread, from, to: from + thread.quote.length }
  })
}

// A commit can return a merged head while the user is already typing the next
// edit. Rebase only disjoint, not-yet-enqueued changes. On any overlap keep the
// exact submitted parent so the server can arbitrate using range timestamps.
export function rebaseDraft(submitted: string, typed: string, accepted: string) {
  if (submitted === accepted) return typed
  const options = { scanLimit: 500, timeout: 35 }
  const remote = diff(submitted, accepted, options)
  let at = 0,
    offset = 0,
    index = 0,
    text = ''
  for (const local of diff(submitted, typed, options)) {
    while (index < remote.length && remote[index].toA < local.fromA) {
      const change = remote[index++]
      offset = change.toB - change.toA
    }
    if (index < remote.length && remote[index].fromA <= local.toA) return undefined
    text += accepted.slice(at, local.fromA + offset) + typed.slice(local.fromB, local.toB)
    at = local.toA + offset
  }
  return text + accepted.slice(at)
}

export interface View extends Document {
  parentOpId?: string
}

export function withThread(
  threads: Thread[],
  thread: Thread,
  { editMessageId, deleteThread }: Pick<Operation, 'editMessageId' | 'deleteThread'>,
) {
  if (deleteThread) return threads.filter((t) => t.id !== thread.id)
  const previous = threads.find((t) => t.id === thread.id)
  if (!previous) return [...threads, thread]
  const messages = new Map(previous.messages.map((m) => [m.id, m]))
  for (const message of thread.messages)
    if (message.id === editMessageId || !messages.has(message.id)) messages.set(message.id, message)
  const combined = {
    ...thread,
    messages: [...messages.values()].sort(
      (a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id),
    ),
  }
  return threads.map((t) => (t === previous ? combined : t))
}

export function overlay(entry: Entry, base: Document | undefined, pending: Operation[]): View | undefined {
  let view: View | undefined = base && { ...base, path: entry.path, deleted: entry.deleted }
  for (const op of pending) {
    if (op.entityId !== entry.id) continue
    if (op.kind === 'create' || op.kind === 'edit' || (op.kind === 'restore' && op.text !== undefined)) {
      const text = op.text ?? ''
      const threads = view ? mapThreads(view.threads, view.text, text) : []
      view = { ...entry, revision: op.baseRevision, text, threads, parentOpId: op.opId }
    } else if (view && op.thread) {
      const [thread] = mapThreads([op.thread], op.baseText ?? view.text, view.text)
      view.threads = withThread(view.threads, thread, op)
    }
  }
  return view
}

/**
 * A loaded note with everything that has happened to it since. What is stored
 * can be the older one, when the browser had no room for the last version.
 */
export function refresh(view: View, entry: Entry, stored: Document | undefined, pending: Operation[]): View {
  const base = stored && stored.revision >= view.revision ? stored : view
  return overlay(entry, base, pending) ?? view
}
