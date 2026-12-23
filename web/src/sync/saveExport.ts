import type { Document, Operation } from '../api'
import type { Repository, Snapshot } from './storage'
import { saveFile } from '../lib/saveFile'
import { saveNote } from '../vault/saveNote'

function dataURL(blob: Blob) {
  // FileReader exposes events only, and our browser target is ES2023.
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

/** Saves everything that the server doesn't have to a file: the open note, or all changes. */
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
