import type { ServerSession } from '../api'
import { readStoredJSON, store } from '../lib/storage'

// The session as this browser knows it.
export interface Session extends ServerSession {
  // The owner chose to stay signed in here, so notes, pending edits and
  // settings may be kept on this device.
  trusted: boolean
}

const key = 'folio.trusted'

/** Where a trusted browser keeps the ID of a new chat until its first message. */
export const newChatKey = ({ vaultId }: ServerSession) => `folio.${vaultId}.new-chat`

// The session this browser was asked to remember. It lets the workspace
// open while the server cannot be reached.
export function remembered() {
  return readStoredJSON(key) as Session | null
}

// Tells whether the browser kept it.
export function remember(session: Session) {
  return store(key, JSON.stringify(session))
}

export function forgetSession() {
  store(key, null)
}

// Whether two sessions are the same owner, vault and browser profile.
export function sameSession(a: ServerSession | null, b: ServerSession) {
  return a?.ownerId === b.ownerId && a?.vaultId === b.vaultId && a?.deviceId === b.deviceId
}
