import { useState, type ReactNode } from 'react'
import { errorMessage } from '../lib/errors'
import { Modal } from './Modal'

/** Asks before something that can't be undone or costs money. */
export function Confirm({
  title,
  action,
  destructive,
  children,
  confirm,
  close,
}: {
  title: string
  /** What the button does, in one word. */
  action: string
  destructive?: boolean
  /** What happens then, and what doesn't. */
  children: ReactNode
  confirm: () => Promise<void>
  close: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function run() {
    setBusy(true)
    try {
      await confirm()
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
        <button
          className={destructive ? 'primary fn-destructive' : 'primary'}
          data-focus
          disabled={busy}
          onClick={() => void run()}
        >
          {action}
        </button>
      </footer>
    </Modal>
  )
}
