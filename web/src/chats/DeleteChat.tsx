import { useState } from 'react'
import type { ChatInfo } from '../api'
import { errorMessage } from '../lib/errors'
import { Modal } from '../ui/Modal'

/** Asks before a chat is deleted for good. */
export function DeleteChat({
  chat,
  remove,
  close,
}: {
  chat: ChatInfo
  remove: (chat: ChatInfo) => Promise<void>
  close: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function confirm() {
    setBusy(true)
    try {
      await remove(chat)
      close()
    } catch (reason) {
      setError(errorMessage(reason))
      setBusy(false)
    }
  }
  return (
    <Modal title="Delete this chat?" close={close}>
      <p>“{chat.title}” is deleted for good. What it changed in your notes stays.</p>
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
