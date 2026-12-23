import { Cloud, CloudAlert, CloudOff, RefreshCw } from 'lucide-react'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'

/** Shows how the sync is doing and starts one on a click. */
export function SyncButton({ vault, onError }: { vault: Vault; onError: (message: string) => void }) {
  async function sync() {
    try {
      await vault.flush()
      await vault.sync()
    } catch (error) {
      onError(errorMessage(error))
    }
  }
  // Online edits sync within moments, so only count changes that have to wait.
  const waiting = vault.expired || vault.error || !vault.online ? vault.pending : 0
  const Icon =
    vault.expired || vault.error
      ? CloudAlert
      : !vault.online
        ? CloudOff
        : vault.status === 'Syncing' && vault.pending
          ? RefreshCw
          : Cloud
  return (
    <button
      onClick={() => void sync()}
      title={vault.error || `${vault.status} · Save and sync now`}
      aria-label="Save and sync now"
      aria-description={vault.status}
      className={vault.pending ? 'icon fn-pending' : 'icon'}
    >
      <Icon size={16} />
      {waiting > 0 && (
        <span className="fn-badge" aria-hidden="true">
          {waiting > 99 ? '99+' : waiting}
        </span>
      )}
    </button>
  )
}
