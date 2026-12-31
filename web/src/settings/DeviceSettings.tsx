import { useState } from 'react'
import { LogOut } from 'lucide-react'
import { errorMessage } from '../lib/errors'
import type { Session } from '../session/session'
import { shareState, stateShared } from '../sync/appState'
import type { Vault } from '../sync/types'

/** What the Device settings page reads and invokes on the vault. */
export type DeviceSync = Pick<Vault, 'status' | 'pending' | 'online' | 'expired' | 'error' | 'flush' | 'sync'>

/** Whether this device looks like the others. Each device has this switch for itself. */
function SharedState() {
  const [shared, setShared] = useState(stateShared)
  return (
    <div className="settings-part" data-setting-id="sharedState">
      <label>
        Sync view and settings
        <input
          type="checkbox"
          role="switch"
          checked={shared}
          onChange={({ target }) => {
            shareState(target.checked)
            setShared(stateShared())
          }}
        />
      </label>
      <small>
        {shared
          ? 'Open folders, panels, reading positions and settings are the same as on your other devices.'
          : 'This device keeps its view and settings to itself. Your notes still sync.'}
      </small>
    </div>
  )
}

/** Sync status, cross-device view preference, and sign-out for this browser. */
export function DeviceSettings({
  session,
  sync,
  onSignOut,
}: {
  session: Session
  sync: DeviceSync
  onSignOut: () => Promise<void> | void
}) {
  const [syncing, setSyncing] = useState(false)
  const [syncError, setSyncError] = useState('')
  const [signingOut, setSigningOut] = useState(false)

  const problem = sync.expired || !!sync.error
  const offline = !sync.online
  const warn = problem || offline || sync.pending > 0
  const pendingChanges = `${sync.pending} ${sync.pending === 1 ? 'change' : 'changes'}`

  async function syncNow() {
    setSyncing(true)
    setSyncError('')
    try {
      await sync.flush()
      await sync.sync()
    } catch (error) {
      setSyncError(errorMessage(error))
    } finally {
      setSyncing(false)
    }
  }

  async function leave() {
    setSigningOut(true)
    try {
      await onSignOut()
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <>
      <div className="settings-part facts" data-setting-id="device-sync">
        <div>
          Status{' '}
          <span className={problem ? 'device-sync-error' : warn ? 'device-sync-warn' : undefined}>
            {sync.status}
          </span>
        </div>
        {sync.error ? (
          <p role="alert">{sync.error}</p>
        ) : offline && sync.pending > 0 ? (
          <small>
            {pendingChanges} {sync.pending === 1 ? 'exists' : 'exist'} only on this browser until synced.
          </small>
        ) : sync.pending > 0 ? (
          <small>
            {pendingChanges} {sync.pending === 1 ? 'is' : 'are'} waiting to sync.
          </small>
        ) : null}
        <button type="button" className="secondary" disabled={syncing} onClick={() => void syncNow()}>
          {syncing ? 'Syncing…' : offline || problem ? 'Retry sync' : 'Sync now'}
        </button>
        {syncError && <small role="alert">{syncError}</small>}
      </div>
      {session.trusted && <SharedState />}
      <div className="settings-part device-signout" data-setting-id="sign-out">
        <button
          type="button"
          className="secondary device-signout-button"
          disabled={signingOut}
          onClick={() => void leave()}
        >
          <LogOut size={15} />
          {signingOut ? 'Signing out…' : 'Sign out'}
        </button>
        <small>
          {sync.pending > 0
            ? `${pendingChanges} ${sync.pending === 1 ? 'exists' : 'exist'} only on this device. Sync before signing out.`
            : session.trusted
              ? 'Signs out on this browser only.'
              : 'Ends this session and clears notes from this tab.'}
        </small>
      </div>
    </>
  )
}
