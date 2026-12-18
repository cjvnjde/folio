import { api } from '../api'
import type { Document, Entry, Operation } from '../types'
import { eachLimited } from './exchange'
import type { Repository, Snapshot } from './storage'

export function pinned(entry: Entry, folders: string[]) {
  return (
    !entry.deleted &&
    entry.kind === 'asset' &&
    folders.some((folder) => !folder || entry.path.startsWith(folder + '/'))
  )
}

export async function download(entry: Entry, signal: AbortSignal) {
  const response = await fetch(`/api/assets/${entry.id}`, {
    mode: 'same-origin',
    cache: 'no-store',
    signal,
  })
  if (!response.ok)
    throw Object.assign(new Error(`Could not download ${entry.path}`), { status: response.status })
  if (response.headers.get('ETag') !== `"${entry.hash}"`)
    throw new Error(`${entry.path} changed during download. Sync and retry.`)
  return response.blob()
}

export async function fill(
  repo: Repository,
  entries: Entry[],
  folders: string[],
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
) {
  const files = entries.filter((e) => (e.kind === 'note' && !e.deleted) || pinned(e, folders))
  let done = 0
  progress(0, files.length)
  const missing: Entry[] = []
  await eachLimited(files, async (entry) => {
    if (entry.kind === 'note') {
      const doc = await repo.document(entry.id)
      if (!doc || entry.hash !== doc.hash || entry.revision !== doc.revision) missing.push(entry)
      else progress(++done, files.length)
    } else if ((await repo.blob(entry.id))?.hash !== entry.hash) missing.push(entry)
    else progress(++done, files.length)
  })
  const estimate = await navigator.storage?.estimate?.()
  if (
    estimate?.quota !== undefined &&
    estimate.usage !== undefined &&
    estimate.quota - estimate.usage < missing.reduce((n, e) => n + e.size, 0)
  ) {
    throw new DOMException('Not enough space for the selected downloads.', 'QuotaExceededError')
  }
  await eachLimited(missing, async (entry) => {
    if (entry.kind === 'note') {
      const doc = await api<Document>(`/api/files/${entry.id}`, { signal })
      signal.throwIfAborted()
      await repo.cache(doc)
    } else {
      const blob = await download(entry, signal)
      signal.throwIfAborted()
      await repo.pin(entry, blob)
    }
    progress(++done, files.length)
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
  const link = document.createElement('a')
  let blob: Blob
  if (unsaved && !snapshot.pending.length) {
    link.download = unsaved.path.split('/').pop()!
    blob = new Blob([unsaved.text], { type: 'text/markdown;charset=utf-8' })
  } else {
    const blobs: Record<string, string> = {}
    const operations: Operation[] = snapshot.pending
    for (const op of operations) {
      if (op.kind !== 'asset') continue
      const data = await repo.blob(op.entityId)
      if (!data) throw new Error(`Missing pending attachment: ${op.path}`)
      blobs[op.entityId] = await dataURL(data.blob)
    }
    link.download = `folio-pending-${new Date().toISOString().slice(0, 10)}.json`
    blob = new Blob(
      [JSON.stringify({ manifest: snapshot.entries, operations, blobs, unsaved }, null, 2)],
      { type: 'application/json' },
    )
  }
  link.href = URL.createObjectURL(blob)
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
}
