import { useState } from 'react'
import { X } from 'lucide-react'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { notify } from '../ui/Toasts'
import { useSettled } from '../ui/useSettled'
import { withoutEnding } from '../vault/paths'

const report = (error: unknown) => notify(errorMessage(error))

/** Says why the vault can't sync, with ways to keep what is not on the server. */
export function SyncAlert({
  vault,
  signIn,
  open,
}: {
  vault: Vault
  signIn: () => void
  open: (id: string) => Promise<boolean>
}) {
  const { expired, error, incomplete, recovery, exportPending } = vault
  if (!expired && !error) return null
  return (
    <div className="alert" role="alert">
      {error || 'Sign in to resume synchronization'} {expired && <button onClick={signIn}>Sign in</button>}{' '}
      {recovery && (
        <button
          title={recovery.path}
          onClick={() =>
            void recovery
              .save()
              .then((entry) => open(entry.id))
              .catch(report)
          }
        >
          Save as new note
        </button>
      )}
      {!incomplete && <button onClick={() => void exportPending().catch(report)}>Export pending work</button>}
    </div>
  )
}

/**
 * Tells a screen reader when the device lost the server, and when all is well again.
 * What the owner has to do something about is in the alert.
 */
export function SyncNews({ vault }: { vault: Pick<Vault, 'online' | 'expired' | 'error' | 'status'> }) {
  const now =
    vault.expired || vault.error
      ? 'Alert'
      : !vault.online
        ? 'Offline'
        : vault.status === 'Synced'
          ? 'Synced'
          : undefined
  const lasting = useSettled(now, 2000)
  const [last, setLast] = useState<typeof now>()
  // That everything is as usual is no news at the start.
  if (lasting && lasting !== last && (last || lasting !== 'Synced')) setLast(lasting)
  return (
    <span className="sr-only" role="status">
      {last !== 'Alert' && last}
    </span>
  )
}

/** Tells about the last automatic merge until it was reviewed or dismissed. */
export function MergeNotice({
  merge,
  open,
  onReview,
}: {
  merge: Vault['review']
  open: (id: string) => Promise<boolean>
  // The merged note is open.
  onReview: () => void
}) {
  // The place of the last one that was seen in the feed of changes.
  const [seen, setSeen] = useState(0)
  if (!merge || merge.cursor <= seen) return null
  return (
    <div className="merge-notice row" role="status">
      <span title={merge.summary}>
        {withoutEnding(merge.path)} · {merge.summary}
      </span>
      <button
        onClick={async () => {
          if (!(await open(merge.id))) return
          setSeen(merge.cursor)
          onReview()
        }}
      >
        Review automatic merge
      </button>
      <button className="icon" title="Dismiss" aria-label="Dismiss" onClick={() => setSeen(merge.cursor)}>
        <X />
      </button>
    </div>
  )
}
