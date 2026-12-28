import { json, limited, sending } from './http'
import type { Ack } from './wire/shared'
import type { Folds, KeptFold } from './wire/vault'

/** What was collapsed or opened after a cursor, in all notes. Without one, all that is. */
export function getFolds(after?: string, signal?: AbortSignal) {
  return json<Folds>('/api/folds' + (after ? `?after=${after}` : ''), { signal: limited(signal) })
}

/** Collapses or opens some of them. */
export function changeFolds(changes: KeptFold[], signal?: AbortSignal) {
  return json<Ack>('/api/folds', sending('POST', { changes }, limited(signal)))
}
