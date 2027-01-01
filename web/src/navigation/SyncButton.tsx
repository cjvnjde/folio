import { useState } from 'react'
import { Cloud, CloudAlert, CloudOff, RefreshCw } from 'lucide-react'
import { errorMessage } from '../lib/errors'
import { syncFails, syncNow } from '../sync/syncHealth'
import type { Vault } from '../sync/types'

/**
 * Quiet status strip shown above the footer only while offline or failing to sync,
 * staying visible until queued changes finish catching up after reconnecting.
 */
export function SyncButton({ vault, onError }: { vault: Vault; onError: (message: string) => void }) {
  const problem = syncFails(vault)
  const offline = !vault.online
  const [catchingUp, setCatchingUp] = useState(false)
  if ((problem || offline) && !catchingUp) setCatchingUp(true)
  else if (!problem && !offline && vault.pending === 0 && catchingUp) setCatchingUp(false)

  if (!problem && !offline && !catchingUp) return null

  async function sync() {
    try {
      await syncNow(vault)
    } catch (error) {
      onError(errorMessage(error))
    }
  }

  const status = vault.status
  const Icon = problem ? CloudAlert : offline ? CloudOff : status === 'Syncing' ? RefreshCw : Cloud
  const spinning = !problem && !offline && status === 'Syncing'
  const retry = offline || problem

  return (
    <button
      onClick={() => void sync()}
      title={vault.error || `${status} · Save and sync now`}
      aria-label={`${status} · Save and sync now`}
      className={problem ? 'fn-sync-bar is-alert' : 'fn-sync-bar'}
    >
      <Icon size={15} className={spinning ? 'spinner' : undefined} />
      <span className="fn-label">{status}</span>
      {retry && <small className="fn-sync-retry">Retry</small>}
    </button>
  )
}
