import { json, limited, sending } from './http'
import type { LoginRequest, Session } from './wire/server'
import type { Ack } from './wire/shared'

export function signIn(password: string, remember: boolean) {
  const body = { password, remember } satisfies LoginRequest
  return json<Session>('/api/session', sending('POST', body, limited()))
}

// Fails with status 401 when this browser is not signed in.
export function getSession(signal?: AbortSignal) {
  return json<Session>('/api/session', { signal: limited(signal) })
}

// Ends the session of this browser.
export function revokeSession() {
  return json<Ack>('/api/session', { method: 'DELETE', signal: limited() })
}
