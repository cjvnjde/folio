import { Cloud, CloudAlert, CloudOff, RefreshCw } from 'lucide-react'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { useSettled } from '../ui/useSettled'

/**
 * Shows how the sync is doing and starts one on a click. The words are beside the cloud
 * where no mouse can rest on it.
 */
export function SyncButton({ vault, onError }: { vault: Vault; onError: (message: string) => void }) {
  async function sync() {
    try {
      await vault.flush()
      await vault.sync()
    } catch (error) {
      onError(errorMessage(error))
    }
  }
  // Every pause in typing saves and syncs, which would only flicker.
  const status = useSettled(vault.status, 400)
  const pending = useSettled(vault.pending > 0, 400)
  // Online edits sync within moments, so only count changes that have to wait.
  const waiting = vault.expired || vault.error || !vault.online ? vault.pending : 0
  const Icon =
    vault.expired || vault.error
      ? CloudAlert
      : !vault.online
        ? CloudOff
        : status === 'Syncing' && pending
          ? RefreshCw
          : Cloud
  return (
    <button
      onClick={() => void sync()}
      title={vault.error || `${status} · Save and sync now`}
      aria-label={`${status} · Save and sync now`}
      className={pending ? 'icon fn-sync fn-pending' : 'icon fn-sync'}
    >
      <span className="fn-cloud">
        <Icon size={16} />
        {waiting > 0 && <small>{waiting > 99 ? '99+' : waiting}</small>}
      </span>
      {/* How many are waiting is on the cloud. */}
      <span className="fn-state">{status.split(' · ')[0]}</span>
    </button>
  )
}
