import { json, limited, sending } from './http'
import type { Status } from './wire/backup'
import type { GitSyncRequest } from './wire/server'

/** What the server knows about the records of the vault in Git, and about the remote. */
export function getGitStatus(signal?: AbortSignal) {
  return json<Status>('/api/git/status', { signal: limited(signal) })
}

// Records the vault now and exchanges it with the remote. That can take long:
// it goes on without this request. Fails with status 409 when Git does, and the
// status then says why.
export function syncGit(confirm: boolean) {
  return json<Status>('/api/git/sync', sending('POST', { confirm } satisfies GitSyncRequest))
}
