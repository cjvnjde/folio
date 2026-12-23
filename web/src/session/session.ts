import type { ServerSession } from '../api'

// The session as this browser knows it.
export interface Session extends ServerSession {
  // The owner chose to stay signed in here, so notes, pending edits and
  // settings may be kept on this device.
  trusted: boolean
}

const key = 'folio.trusted'

// The session this browser was asked to remember. It lets the workspace
// open while the server cannot be reached.
export function remembered(): Session | null {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null')
  } catch {
    return null
  }
}

export function remember(session: Session) {
  localStorage.setItem(key, JSON.stringify(session))
}

export function forgetSession() {
  localStorage.removeItem(key)
}

// Whether two sessions are the same owner, vault and browser profile.
export function sameSession(a: ServerSession | null, b: ServerSession) {
  return a?.ownerId === b.ownerId && a?.vaultId === b.vaultId && a?.deviceId === b.deviceId
}
