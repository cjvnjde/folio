import { useMemo, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import type { Entry } from '../api'
import { pageImage } from '../icons/pageIcons'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { presentation } from '../navigation/tree'
import { Modal } from '../ui/Modal'
import { clock, day, fullDate } from '../vault/dates'
import { dirname, noteName, withoutEnding } from '../vault/paths'
import { newNote } from '../vault/templates'
import { pageTitle } from '../vault/titles'
import type { LinkTarget, OpenOptions } from './usePageNavigation'

function deletedWhen(at: string) {
  const when = day(at)
  return when === 'Today' || when === 'Yesterday' ? `Deleted ${when.toLowerCase()}` : `Deleted ${when}`
}

/** Asks what to do about a link that fits several files, only trashed ones, or none yet. */
export function LinkDialog({
  target: { path, anchor, matches, trashed = [] },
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
  const [busy, setBusy] = useState('')
  const paths = useMemo(
    () => new Map(vault.entries.filter((entry) => !entry.deleted).map((entry) => [entry.path, entry])),
    [vault.entries],
  )
  // Two deleted copies of the same path on the same day need their time to tell them apart.
  const sameDay = useMemo(() => {
    const seen = new Set<string>()
    const repeated = new Set<string>()
    for (const entry of trashed) {
      if (!entry.deletedAt) continue
      const key = `${entry.path}\0${day(entry.deletedAt)}`
      if (seen.has(key)) repeated.add(key)
      else seen.add(key)
    }
    return repeated
  }, [trashed])

  const isAsset = trashed.length > 0 && trashed.every((entry) => entry.kind === 'asset')
  const noun = isAsset ? 'file' : 'note'
  const canCreate = !isAsset

  async function create() {
    if (busy) return
    setBusy('create')
    setError('')
    try {
      const title = pageTitle(noteName(path))
      const text = await newNote(path, title, vault.entries, vault.read)
      const entry = await vault.create(path, 'note', text)
      if (!(await open(entry.id, { anchor }))) close()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy('')
    }
  }

  async function restore(entry: Entry) {
    if (busy) return
    setBusy(entry.id)
    setError('')
    try {
      await vault.restore(entry.id)
      if (!(await open(entry.id, { anchor }))) close()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy('')
    }
  }

  const heading = matches.length
    ? 'Choose a destination'
    : trashed.length
      ? `Restore linked ${noun}?`
      : 'Create linked note?'

  const single = !matches.length && trashed.length === 1 ? trashed[0] : undefined
  const singleView = single ? presentation(single) : undefined
  const singleFolder = single ? dirname(single.path) : ''

  return (
    <Modal title={heading} close={close}>
      {matches.length ? (
        <div className="fn-results">
          {matches.map((entry) => {
            const { icon, title, Glyph } = presentation(entry)
            return (
              <button
                key={entry.id}
                type="button"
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
      ) : single && singleView ? (
        <>
          <div className="fn-results">
            <div className="fn-result">
              {pageImage(paths, single, vault) || singleView.icon || <singleView.Glyph size={17} />}
              <div>
                <strong>{singleView.title}</strong>
                <small>
                  {singleFolder}
                  {singleFolder && ' · '}
                  {single.deletedAt ? (
                    <time dateTime={single.deletedAt} title={fullDate(single.deletedAt)}>
                      {deletedWhen(single.deletedAt)}
                    </time>
                  ) : (
                    'In the trash'
                  )}
                </small>
              </div>
            </div>
          </div>
          {error && <p role="alert">{error}</p>}
          <footer className={canCreate ? 'link-actions' : undefined}>
            {canCreate && (
              <button type="button" className="link-instead" disabled={!!busy} onClick={() => void create()}>
                {busy === 'create' ? 'Creating…' : 'Create new instead'}
              </button>
            )}
            <button
              type="button"
              className="primary"
              data-focus
              disabled={!!busy}
              onClick={() => void restore(single)}
            >
              <RotateCcw size={15} /> {busy === single.id ? 'Restoring…' : 'Restore'}
            </button>
          </footer>
        </>
      ) : trashed.length > 1 ? (
        <>
          <p className="muted">
            {trashed.length} matching {noun}s are in the trash.
          </p>
          <div className="fn-results">
            {trashed.map((entry, index) => {
              const { icon, title, Glyph } = presentation(entry)
              const folder = dirname(entry.path)
              const when = entry.deletedAt && day(entry.deletedAt)
              const showClock = when && sameDay.has(`${entry.path}\0${when}`)
              return (
                <div key={entry.id} className="fn-result">
                  {pageImage(paths, entry, vault) || icon || <Glyph size={17} />}
                  <div>
                    <strong>{title}</strong>
                    <small>
                      {folder}
                      {folder && entry.deletedAt && ' · '}
                      {entry.deletedAt && (
                        <time dateTime={entry.deletedAt} title={fullDate(entry.deletedAt)}>
                          {showClock ? `${when}, ${clock(entry.deletedAt)}` : when}
                        </time>
                      )}
                    </small>
                  </div>
                  <button
                    type="button"
                    aria-label={`Restore ${entry.path}`}
                    data-focus={index === 0 ? '' : undefined}
                    disabled={!!busy}
                    onClick={() => void restore(entry)}
                  >
                    <RotateCcw size={14} /> {busy === entry.id ? 'Restoring…' : 'Restore'}
                  </button>
                </div>
              )
            })}
          </div>
          {error && <p role="alert">{error}</p>}
          {canCreate && (
            <footer className="link-actions">
              <button type="button" className="link-instead" disabled={!!busy} onClick={() => void create()}>
                {busy === 'create' ? 'Creating…' : `Create ${withoutEnding(path)} instead`}
              </button>
            </footer>
          )}
        </>
      ) : (
        <button type="button" className="primary" disabled={!!busy} onClick={() => void create()}>
          Create {withoutEnding(path)}
        </button>
      )}
      {!trashed.length && error && <p role="alert">{error}</p>}
    </Modal>
  )
}
