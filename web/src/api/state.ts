import { json, limited, sending } from './http'
import type { AppState, StateChange } from './wire/server'
import type { Ack } from './wire/shared'

/** What changed about the app after a cursor, on any device. Without one, all that is kept. */
export function getState(after?: string, signal?: AbortSignal) {
  return json<AppState>('/api/state' + (after ? `?after=${after}` : ''), { signal: limited(signal) })
}

/** Shares what was chosen on this device. */
export function changeState(changes: StateChange[], signal?: AbortSignal) {
  return json<Ack>('/api/state', {
    ...sending('POST', { changes }, limited(signal)),
    // The owner goes to another device, and this one ends the page at any moment.
    keepalive: document.hidden,
  })
}
