import { ApiError, bytes, json, limited, request, sending } from './http'
import type { DocumentView, Page, SyncFailure, Tree, Version } from './wire/server'
import type { Ack } from './wire/shared'
import type { CanvasResult } from './wire/tools'
import type { Document, Entry, Hit, Operation, Receipt, References, Revision, Tag } from './wire/vault'

const file = (id: string) => `/api/files/${encodeURIComponent(id)}`
const get = <T>(path: string, signal?: AbortSignal) => json<T>(path, { signal: limited(signal) })

// Every entry of the vault with the cursor it was read at.
export function getTree(signal?: AbortSignal) {
  return get<Tree>('/api/tree', signal)
}

// What happened after a cursor, a page at a time. Fails with status 410 when
// the server can no longer replay from there: read the tree again.
export function getChanges(after: number, signal?: AbortSignal) {
  return get<Page>(`/api/changes?after=${after}`, signal)
}

export function getDocument(id: string, signal?: AbortSignal) {
  return get<Document>(file(id), signal)
}

// Several notes at once, in this order. What is gone by now is left out. A long
// answer ends early: ask again for what comes after its last note.
export function getDocuments(ids: string[], signal?: AbortSignal) {
  return json<Document[]>('/api/documents', sending('POST', { ids }, limited(signal)))
}

// A page of a file's revisions, newest first, older than `before`.
export async function getHistory(id: string, before: number, signal?: AbortSignal) {
  const versions = await get<Version[]>(`${file(id)}/history?compact=1&before=${before}`, signal)
  // A text comes without what it shares with the one above it.
  let above = ''
  return versions.map(({ sharedStart = 0, sharedEnd = 0, ...version }): Revision => {
    if (sharedStart || sharedEnd)
      version.text =
        above.slice(0, sharedStart) + (version.text ?? '') + above.slice(above.length - sharedEnd)
    above = version.text ?? ''
    return version
  })
}

export function getLinks(id: string, signal?: AbortSignal) {
  return get<References>(`${file(id)}/links`, signal)
}

export function searchNotes(query: string, folder: string, signal?: AbortSignal) {
  return get<Hit[]>(`/api/search?${new URLSearchParams({ q: query, folder })}`, signal)
}

export function searchSemantic(query: string, folder: string, signal?: AbortSignal) {
  return get<Hit[]>(`/api/search/semantic?${new URLSearchParams({ q: query, folder })}`, signal)
}

export function getTags(signal?: AbortSignal) {
  return get<Tag[]>('/api/tags', signal)
}

// The first use in every note of a tag or one nested below it.
export function getTagged(name: string, signal?: AbortSignal) {
  return get<Hit[]>(`/api/tags/${name.split('/').map(encodeURIComponent).join('/')}`, signal)
}

// Applies operations in order. Each one arrives already encoded, so the
// caller can bound the size of the request. When the server stops part-way,
// syncFailure tells what it saved.
export function postOperations(encoded: string[], signal?: AbortSignal) {
  const body = `{"operations":[${encoded.join(',')}]}`
  return json<Page>('/api/sync', { method: 'POST', body, signal: limited(signal, body.length) })
}

// What the server answered when it stopped a batch of operations.
export function syncFailure(error: unknown) {
  const body = error instanceof ApiError ? (error.body as Partial<SyncFailure> | undefined) : undefined
  return body?.failedOpId ? (body as SyncFailure) : undefined
}

export function uploadAsset(
  operation: Operation,
  data: Blob,
  name: string | undefined,
  signal?: AbortSignal,
) {
  const body = new FormData()
  body.append('operation', JSON.stringify(operation))
  body.append('file', data, name)
  return json<Receipt>('/api/assets', { method: 'POST', body, signal: limited(signal, data.size) })
}

// Permanently deletes everything in the trash.
export function emptyTrash() {
  return json<Ack>('/api/trash', { method: 'DELETE', signal: limited() })
}

// Where the browser itself can load an attachment from, as it is now or in an
// older version.
export function assetPath(id: string, revision?: number) {
  return `/api/assets/${id}${revision ? `?revision=${revision}` : ''}`
}

// What is in an Office file or an e-book, to show it.
export function getDocumentView(id: string, signal?: AbortSignal) {
  return get<DocumentView>(`${assetPath(id)}/document`, signal)
}

// A picture in such a file, by the name that it has there.
export async function getDocumentPicture(id: string, name: string, signal?: AbortSignal) {
  return bytes(
    await request(`${assetPath(id)}/picture?${new URLSearchParams({ name })}`, { signal: limited(signal) }),
  )
}

// Where the browser itself can load a note as an archive, with its files and
// the notes it links to.
export function zipPath(id: string) {
  return `${file(id)}/zip`
}

const download = ({ id, path, size }: Entry, signal?: AbortSignal, revision?: number) =>
  request(assetPath(id, revision), { signal: limited(signal, size) }).catch((error) => {
    if (error instanceof ApiError) throw new ApiError(`Could not download ${path}`, error.status, error.body)
    throw error
  })

// An attachment's bytes in one of its versions, also when it is in the trash.
export async function fetchAssetVersion(entry: Entry, revision: number, signal?: AbortSignal) {
  return bytes(await download(entry, signal, revision))
}

// An attachment's bytes. Fails when the server has other content than the hash
// the caller expects.
export async function fetchAsset(entry: Entry, signal?: AbortSignal) {
  const { hash, path } = entry
  const response = await download(entry, signal)
  // A proxy that packs the answer adds to the tag: W/"hash" or "hash-gzip".
  if (!hash || !response.headers.get('ETag')?.includes(hash))
    throw new Error(`${path} changed during download. Sync and retry.`)
  return bytes(response)
}

// Tells when something in the vault changed. A message carries no data:
// getChanges has it. An event named canvas is the CanvasCall of an agent, which
// answerAgent answers.
export function changeEvents() {
  return new EventSource('/api/events')
}

// Tells an agent how a canvas looks. Fails with status 404 when another browser
// did that already.
export function answerAgent(call: string, result: CanvasResult) {
  return json<Ack>(`/api/canvas/${encodeURIComponent(call)}`, sending('PUT', result, limited()))
}
