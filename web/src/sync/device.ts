import type { Session } from '../session/session'
import { namespace, Repository } from './storage'

/**
 * Removes what an earlier sign-in kept on this device, for an owner who does
 * not want to stay signed in now. Fails when that would lose edits.
 */
export async function clearDevice(session: Session) {
  // Look first, because opening a database creates it. A browser that cannot
  // keep databases has none to clear.
  const databases = await indexedDB.databases().catch(() => [])
  const name = namespace(session)
  if (!databases.some((database) => database.name === name)) return
  const repo = new Repository()
  const { pending } = await repo.start({ ...session, trusted: true })
  if (pending.length)
    throw new Error(
      'This device has changes that did not sync yet. Choose “Keep me signed in” to send them, then sign out.',
    )
  await repo.clear()
  if (typeof BroadcastChannel === 'undefined') return
  const channel = new BroadcastChannel(name)
  channel.postMessage('forget')
  channel.close()
}
