import { useMemo, useState } from 'react'
import { pageImage } from '../icons/pageIcons'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { presentation } from '../navigation/tree'
import { Modal } from '../ui/Modal'
import { dirname, noteName, withoutEnding } from '../vault/paths'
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
  const [busy, setBusy] = useState(false)
  const paths = useMemo(() => new Map(vault.entries.map((entry) => [entry.path, entry])), [vault.entries])
  async function create() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const title = pageTitle(noteName(path))
      const text = await newNote(path, title, vault.entries, vault.read)
      const entry = await vault.create(path, 'note', text)
      await open(entry.id, { anchor })
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={matches.length ? 'Choose a destination' : 'Create linked note?'} close={close}>
      {matches.length ? (
        <div className="fn-results">
          {matches.map((entry) => {
            const { icon, title, Glyph } = presentation(entry)
            return (
              <button
                key={entry.id}
                className="fn-result"
                title={entry.path}
                onClick={() => void open(entry.id, { anchor })}
              >
                {pageImage(paths, entry, vault) || icon || <Glyph size={17} />}
                <div>
                  <strong>{title}</strong>
                  <small>{dirname(entry.path)}</small>
                </div>
              </button>
            )
          })}
        </div>
      ) : (
        <button className="primary" disabled={busy} onClick={() => void create()}>
          Create {withoutEnding(path)}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </Modal>
  )
}
