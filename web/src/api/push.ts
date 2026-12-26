import { json, limited, sending } from './http'
import type { PushDevice, PushKey } from './wire/server'

/** What the browser needs to take notifications of this server. */
export function getPushKey() {
  return json<PushKey>('/api/push', { signal: limited() })
}

/** Sends the notifications of the assistant to this device, until it signs out. */
export function addPush(device: PushDevice) {
  return json<void>('/api/push', sending('PUT', device, limited()))
}

export function removePush() {
  return json<void>('/api/push', { method: 'DELETE', signal: limited() })
}
