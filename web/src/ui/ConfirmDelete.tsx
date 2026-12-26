import { useState, type ReactNode } from 'react'
import { errorMessage } from '../lib/errors'
import { Modal } from './Modal'

/** Asks before something is deleted that nobody can bring back. */
export function ConfirmDelete({
  title,
  children,
  remove,
  close,
}: {
  title: string
  /** What is lost with it, and what is not. */
  children: ReactNode
  remove: () => Promise<void>
  close: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function confirm() {
    setBusy(true)
    try {
      await remove()
      close()
    } catch (reason) {
      setError(errorMessage(reason))
      setBusy(false)
    }
  }
  return (
    <Modal title={title} close={close}>
      <p>{children}</p>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button disabled={busy} onClick={close}>
          Cancel
        </button>
        <button className="primary fn-destructive" data-focus disabled={busy} onClick={() => void confirm()}>
          Delete
        </button>
      </footer>
    </Modal>
  )
}
