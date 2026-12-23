import { getDocument, type Document, type Entry, type Operation } from '../api'
import { eachLimited } from '../lib/eachLimited'
import type { Repository, Snapshot } from './storage'
import { saveFile } from '../lib/saveFile'
import { saveNote } from '../vault/saveNote'

export function pinned(entry: Entry, folders: string[]) {
  return (
    !entry.deleted &&
    entry.kind === 'asset' &&
    folders.some((folder) => !folder || entry.path.startsWith(folder + '/'))
  )
}

export async function fill(repo: Repository, entries: Entry[], signal: AbortSignal) {
  const files = entries.filter((e) => !e.deleted && e.kind !== 'folder')
  const missing: Entry[] = []
  await eachLimited(files, async (entry) => {
    if (entry.kind === 'note') {
      const doc = await repo.document(entry.id)
      if (!doc || entry.hash !== doc.hash || entry.revision !== doc.revision) missing.push(entry)
    } else if ((await repo.blob(entry.id))?.hash !== entry.hash) missing.push(entry)
  })
  const estimate = await navigator.storage?.estimate?.()
  if (
    estimate?.quota !== undefined &&
    estimate.usage !== undefined &&
    estimate.quota - estimate.usage < missing.reduce((n, e) => n + e.size, 0)
  ) {
    throw new DOMException('Not enough space for the offline vault.', 'QuotaExceededError')
  }
  await eachLimited(missing, async (entry) => {
    if (entry.kind === 'note') {
      const doc = await getDocument(entry.id, signal)
      signal.throwIfAborted()
      await repo.cache(doc)
    } else {
      const blob = await repo.download(entry, signal)
      signal.throwIfAborted()
      await repo.pin(entry, blob)
    }
  })
}

function dataURL(blob: Blob) {
  // FileReader exposes events only, and our browser target is ES2023.
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

export async function saveExport(repo: Repository, snapshot: Snapshot, unsaved?: Document) {
  if (unsaved && !snapshot.pending.length) return saveNote(unsaved.path, unsaved.text)
  const blobs: Record<string, string> = {}
  const operations: Operation[] = snapshot.pending
  for (const op of operations) {
    if (op.kind !== 'asset') continue
    const data = await repo.blob(op.entityId)
    if (!data) throw new Error(`Missing pending attachment: ${op.path}`)
    blobs[op.entityId] = await dataURL(data.blob)
  }
  const content = JSON.stringify({ manifest: snapshot.entries, operations, blobs, unsaved }, null, 2)
  saveFile(
    `folio-pending-${new Date().toISOString().slice(0, 10)}.json`,
    new Blob([content], { type: 'application/json' }),
  )
}
