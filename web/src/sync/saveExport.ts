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

/**
 * Saves everything that the server doesn't have to a file: the open note or canvas, or all
 * changes. This can be the only way to keep them, so what can't be read is only named in it.
 */
export async function saveExport(
  repo: Repository,
  snapshot: Snapshot,
  unsaved?: Document,
  canvas?: { path: string; text: string },
) {
  const { entries: manifest, pending: operations } = snapshot
  if (!operations.length) {
    if (unsaved && !canvas) return saveNote(unsaved.path, unsaved.text)
    if (canvas && !unsaved) return saveFile(basename(canvas.path), new Blob([canvas.text]))
  }
  const blobs: Record<string, string> = {}
  const missing: string[] = []
  for (const op of operations) {
    if (op.kind !== 'asset') continue
    const key = bytesKey(op)
    const bytes = repo.blob(key).then((data) => data && dataURL(data.blob))
    const url = await bytes.catch(() => undefined)
    if (url) blobs[key] = url
    else missing.push(op.path!)
  }
  const content = JSON.stringify({ manifest, operations, blobs, missing, unsaved, canvas }, null, 2)
  saveFile(
    `folio-pending-${new Date().toISOString().slice(0, 10)}.json`,
    new Blob([content], { type: 'application/json' }),
  )
}
