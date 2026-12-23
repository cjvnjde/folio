import type { Document } from '../api'
import { bytesKey, type Repository, type Snapshot } from './storage'
import { saveFile } from '../lib/saveFile'
import { basename } from '../vault/paths'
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

/** Saves everything that the server doesn't have to a file: the open note or drawing, or all changes. */
export async function saveExport(
  repo: Repository,
  snapshot: Snapshot,
  unsaved?: Document,
  drawing?: { path: string; text: string },
) {
  const { entries: manifest, pending: operations } = snapshot
  if (!operations.length) {
    if (unsaved && !drawing) return saveNote(unsaved.path, unsaved.text)
    if (drawing && !unsaved) return saveFile(basename(drawing.path), new Blob([drawing.text]))
  }
  const blobs: Record<string, string> = {}
  for (const op of operations) {
    if (op.kind !== 'asset') continue
    const data = await repo.blob(bytesKey(op))
    if (!data) throw new Error(`Missing pending attachment: ${op.path}`)
    blobs[bytesKey(op)] = await dataURL(data.blob)
  }
  const content = JSON.stringify({ manifest, operations, blobs, unsaved, drawing }, null, 2)
  saveFile(
    `folio-pending-${new Date().toISOString().slice(0, 10)}.json`,
    new Blob([content], { type: 'application/json' }),
  )
}
