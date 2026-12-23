import { useState } from 'react'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { Modal } from '../ui/Modal'
import { basename } from '../vault/paths'
import { newNote } from '../vault/templates'
import { pageTitle } from '../vault/titles'
import type { LinkTarget, OpenOptions } from './usePageNavigation'

/** Asks what to do about a link that fits several files, or none yet. */
export function LinkDialog({
  target: { path, anchor, matches },
  vault,
  open,
  close,
}: {
  target: LinkTarget
  vault: Vault
  open: (id: string, options: OpenOptions) => Promise<boolean>
  close: () => void
}) {
  const [error, setError] = useState('')
  async function create() {
    try {
      const title = pageTitle(basename(path).replace(/\.md$/i, ''))
      const text = await newNote(path, title, vault.entries, vault.read)
      const entry = await vault.create(path, 'note', text)
      await open(entry.id, { anchor })
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }
  return (
    <Modal title={matches.length ? 'Choose a destination' : 'Create linked note?'} close={close}>
      {matches.length ? (
        matches.map((entry) => (
          <button key={entry.id} onClick={() => void open(entry.id, { anchor })}>
            {entry.path}
          </button>
        ))
      ) : (
        <button className="primary" onClick={() => void create()}>
          Create {path}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </Modal>
  )
}
