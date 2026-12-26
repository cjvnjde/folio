import { useState } from 'react'
import { RotateCcw, Search } from 'lucide-react'
import { emptyTrash, type Entry } from '../api'
import { pageImage } from '../icons/pageIcons'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { Modal } from '../ui/Modal'
import { day } from '../vault/dates'
import { dirname, oneForm } from '../vault/paths'
import { Marked, wordPattern } from './Marked'
import { presentation, type Tree } from './tree'

/** What is in the trash, to restore or to delete for good. */
export function TrashDialog({ tree, vault, close }: { tree: Tree; vault: Vault; close: () => void }) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [query, setQuery] = useState('')
  const plain = (text: string) => oneForm(text).toLowerCase()
  const words = plain(query).split(/\s+/).filter(Boolean)
  const pattern = words.length ? wordPattern(query) : undefined
  const found = tree.trash.filter(({ path }) => words.every((word) => plain(path).includes(word)))
  async function apply(entry?: Entry) {
    setBusy(entry?.id ?? 'clear')
    setError('')
    try {
      if (entry) await vault.restore(entry.id)
      else {
        await vault.sync()
        await emptyTrash()
        await vault.sync()
      }
      setConfirm(false)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy('')
    }
  }
  return (
    <Modal title="Trash" close={close} size="list">
      {/* All of a short list is in sight. */}
      {(tree.trash.length > 10 || query) && (
        <div className="fn-query">
          <Search size={17} />
          <input
            aria-label="Find in the trash"
            autoComplete="off"
            spellCheck={false}
            placeholder="Find in the trash…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="fn-results">
        {found.length === 0 && (
          <p className="fn-empty" role="status">
            {tree.trash.length ? 'No matches' : 'Trash is empty'}
          </p>
        )}
        {found.map((item) => {
          const { icon, title, Glyph } = presentation(item)
          return (
            <div key={item.id} className="fn-result">
              {pageImage(tree.paths, item, vault) || icon || <Glyph size={17} />}
              <div>
                <strong>
                  <Marked text={title} pattern={pattern} />
                </strong>
                <small>
                  {dirname(item.path)}
                  {dirname(item.path) && item.deletedAt && ' · '}
                  {item.deletedAt && (
                    <time dateTime={item.deletedAt} title={new Date(item.deletedAt).toLocaleString()}>
                      {day(item.deletedAt)}
                    </time>
                  )}
                </small>
              </div>
              <button
                type="button"
                aria-label={`Restore ${item.path}`}
                disabled={!!busy}
                onClick={() => void apply(item)}
              >
                <RotateCcw size={14} /> {busy === item.id ? 'Restoring…' : 'Restore'}
              </button>
            </div>
          )
        })}
      </div>
      {tree.trash.length > 0 && (
        <footer className="fn-trash-tools">
          {confirm ? (
            <>
              <span>Permanently delete everything in the trash?</span>
              <button disabled={!!busy} onClick={() => setConfirm(false)}>
                Cancel
              </button>
              <button className="primary fn-destructive" disabled={!!busy} onClick={() => void apply()}>
                {busy === 'clear' ? 'Clearing…' : 'Delete permanently'}
              </button>
            </>
          ) : (
            <>
              <span>Items are kept for 30 days.</span>
              <button disabled={!!busy || !vault.online || vault.expired} onClick={() => setConfirm(true)}>
                Clear trash
              </button>
            </>
          )}
        </footer>
      )}
    </Modal>
  )
}
