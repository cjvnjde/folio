import { diff } from '@codemirror/merge'
import type { Document, Entry, Operation, Thread } from '../types'
import type { Snapshot } from './storage'

export const bytes = (text: string) => new Blob([text]).size

export function validateText(text: string) {
  if (text.includes('\0') || /[\ud800-\udfff]/u.test(text))
    throw new Error('The note contains invalid text.')
  if (bytes(text) > 4 * 1024 * 1024)
    throw new Error('Note exceeds 4 MiB. Export a copy or shorten the note before syncing.')
}

export function validatePath(entries: Entry[], path: string, kind: Entry['kind'], id?: string) {
  const parts = path.split('/')
  if (
    parts.some((p) => !p || /^(?:\.|%2e)/i.test(p) || p.trim() !== p || bytes(p) > 255) ||
    bytes(path) > 4095 ||
    /[\p{Cc}:\\]|%2f|%5c/iu.test(path)
  ) {
    throw new Error('Use a visible filename without reserved characters or empty path segments.')
  }
  if (kind !== 'folder' && /\.md$/i.test(path) !== (kind === 'note'))
    throw new Error('Only notes can have a .md extension.')
  for (const entry of entries) {
    if (entry.deleted) continue
    if (entry.id !== id && path === entry.path)
      throw new Error('A file or folder with this name already exists.')
    if (!path.startsWith(entry.path + '/')) continue
    if (entry.id === id) throw new Error('A folder cannot be moved inside itself.')
    if (entry.kind !== 'folder') throw new Error(`${entry.path} is not a folder.`)
  }
}

export function attachmentFolder(assets: string, path: string) {
  return assets || path.slice(0, path.lastIndexOf('/') + 1) + 'assets'
}

export function availableName(entries: Entry[], folder: string, name: string) {
  const path = folder ? `${folder}/${name}` : name
  const taken = new Set(entries.filter((e) => !e.deleted).map((e) => e.path))
  if (!taken.has(path)) return path
  const ext = path.match(/\.[^./]+$/)?.[0] ?? ''
  const stem = path.slice(0, path.length - ext.length)
  for (let i = 2; ; i++) {
    const candidate = `${stem} (${i})${ext}`
    if (!taken.has(candidate)) return candidate
  }
}

// Overlay local intent on the last compared manifest. Acknowledging one
// operation never reverts the path, deletion state, or draft of a later one.
export function project({ entries, pending }: Pick<Snapshot, 'entries' | 'pending'>): Entry[] {
  if (!pending.length) return entries
  const tree = new Map(entries.map((e) => [e.id, e]))
  for (const op of pending) {
    const id = op.entityId
    const entry = tree.get(id)
    if (op.kind === 'create' || op.kind === 'asset') {
      tree.set(id, {
        id,
        path: op.path!,
        kind: op.fileKind!,
        revision: 0,
        size: op.text ? bytes(op.text) : 0,
        hash: '',
      })
    } else if (entry && op.kind !== 'thread') {
      const path = op.kind === 'move' ? op.path! : entry.path
      const deleted = op.kind === 'trash'
      const trashGroup = deleted ? op.opId : undefined
      const size = op.text === undefined ? entry.size : bytes(op.text)
      tree.set(id, { ...entry, path, deleted, trashGroup, size })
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
        })
      }
    }
  }
  return [...tree.values()]
}

// Whether two states of one file have the same content. A new upload has no
// hash until the server stores it, unchanged, as the file's first revision.
export function sameContent(a: Pick<Entry, 'hash' | 'revision'>, b: Pick<Entry, 'hash' | 'revision'>) {
  return a.hash === b.hash || (!a.hash !== !b.hash && a.revision + b.revision === 1)
}

function locate(thread: Thread, text: string) {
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
    if (touched || after.slice(from, from + thread.quote.length) !== thread.quote)
      from = locate(thread, after)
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

export function overlay(
  entry: Entry,
  base: Document | undefined,
  pending: Operation[],
): View | undefined {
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
