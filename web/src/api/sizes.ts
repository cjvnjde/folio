import { json, limited, sending } from './http'
import type { KeptSize, Sizes } from './wire/server'
import type { Ack } from './wire/shared'

/** The sizes of blocks that changed after a cursor. 0 gives all of them. */
export function getSizes(after: number, signal?: AbortSignal) {
  return json<Sizes>(`/api/sizes?after=${after}`, { signal: limited(signal) })
}

/** Chooses, moves or takes away some of them. */
export function changeSizes(changes: KeptSize[], signal?: AbortSignal) {
  return json<Ack>('/api/sizes', sending('POST', { changes }, limited(signal)))
}
