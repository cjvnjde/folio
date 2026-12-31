import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { RotateCcw, Search } from 'lucide-react'
import { emptyTrash, type Entry } from '../api'
import { pageImage } from '../icons/pageIcons'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { Modal } from '../ui/Modal'
import { takeFocus } from '../ui/takeFocus'
import { day, fullDate } from '../vault/dates'
import { dirname } from '../vault/paths'
import { folded } from '../lib/text'
import { Marked, wordPattern } from '../ui/Marked'
import { presentation, type Tree } from './tree'

/** What is in the trash, to restore or to delete for good. */
export function TrashDialog({ tree, vault, close }: { tree: Tree; vault: Vault; close: () => void }) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [query, setQuery] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const tools = useRef<HTMLElement>(null)
  const words = folded(query).split(/\s+/).filter(Boolean)
  const pattern = words.length ? wordPattern(query) : undefined
  const found = tree.trash.filter(({ path }) => words.every((word) => folded(path).includes(word)))
  // The button that was used is gone or changed, so the focus goes to what took its place.
  function focus(place: HTMLElement | null, index = 0) {
    const buttons = place?.querySelectorAll('button') ?? []
    takeFocus(
      buttons[Math.min(index, buttons.length - 1)] ??
        list.current?.closest('dialog')?.querySelector('button'),
    )
  }
  function ask(value: boolean) {
    flushSync(() => setConfirm(value))
    focus(tools.current)
  }
  async function apply(entry?: Entry) {
    const index = entry ? found.indexOf(entry) : 0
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
      flushSync(() => setBusy(''))
      focus(entry ? list.current : tools.current, index)
    }
  }
  return (
    <Modal title="Trash" close={close} size="list">
      {/* All of a short list is in sight. */}
      {(tree.trash.length > 10 || query) && (
        <div className="field fn-query">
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
      <div className="fn-results" ref={list}>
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
                    <time dateTime={item.deletedAt} title={fullDate(item.deletedAt)}>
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
        <footer className="fn-trash-tools" ref={tools}>
          {confirm ? (
            <>
              <span>Permanently delete everything in the trash?</span>
              <button disabled={!!busy} onClick={() => ask(false)}>
                Cancel
              </button>
              <button className="primary fn-destructive" disabled={!!busy} onClick={() => void apply()}>
                {busy === 'clear' ? 'Clearing…' : 'Delete permanently'}
              </button>
            </>
          ) : (
            <>
              <span>Items are kept for 30 days.</span>
              <button disabled={!!busy || !vault.online || vault.expired} onClick={() => ask(true)}>
                Clear trash
              </button>
            </>
          )}
        </footer>
      )}
    </Modal>
  )
}
