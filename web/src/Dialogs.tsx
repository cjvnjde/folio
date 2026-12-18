import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { diffLines } from 'diff'
import { ChevronRight, X } from 'lucide-react'
import { api } from './api'
import type { Entry, Revision, Vault } from './types'

export function Modal({
  title,
  close,
  children,
  wide = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      className={'dialog folio-dialog' + (wide ? ' large' : '')}
      aria-label={title}
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div>
        <header>
          <h2>{title}</h2>
          <button className="icon" title="Close" onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  )
}
export function Versions({
  item,
  vault,
  close,
  compare,
}: {
  item: Entry
  vault: Vault
  close: () => void
  compare?: () => void
}) {
  const [rows, setRows] = useState<Revision[]>([]),
    [index, setIndex] = useState(0),
    [error, setError] = useState(''),
    [alternative, setAlternative] = useState(false)
  const [busy, setBusy] = useState(false)
  const [end, setEnd] = useState(false)
  const request = useRef<AbortController | null>(null)
  async function load(before = 0) {
    request.current?.abort()
    const { signal } = (request.current = new AbortController())
    setBusy(true)
    setError('')
    try {
      const page = await api<Revision[]>(`/api/files/${item.id}/history?before=${before}`, { signal })
      if (signal.aborted) return
      setRows((previous) => (before ? [...previous, ...page] : page))
      setEnd(!page.length || page.at(-1)?.revision === 1)
      if (!before) setIndex(0)
    } catch (e) {
      if (!signal.aborted) setError((e as Error).message)
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }
  // Keep the comparison stable, but follow newly saved edits in the sidebar.
  const revision = compare ? item.revision : undefined
  useEffect(() => {
    if (revision !== 0) void load()
    return () => request.current?.abort()
  }, [item.id, revision])
  const row = rows[index],
    text = alternative ? row?.alternative : row?.text
  const changes = useMemo(
    () => (compare ? undefined : diffLines(vault.doc?.text ?? '', text ?? '', { timeout: 300 })),
    [compare, vault.doc?.text, text],
  )
  async function restore(version: Revision) {
    setBusy(true)
    setError('')
    try {
      if (alternative && text !== undefined) {
        if (vault.doc?.id !== item.id) throw new Error('Open this note before restoring')
        vault.edit(text)
        await vault.flush()
      } else await vault.restore(item.id, version)
      if (!compare) close()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const list = (
    <>
      {rows.map((r, i) => {
        const current = index === i && (!compare || (r.text ?? '') === vault.doc?.text)
        return (
          <button
            key={r.revision}
            aria-pressed={current}
            disabled={!!compare && (busy || current)}
            onClick={() => {
              setIndex(i)
              setAlternative(false)
              if (compare) void restore(r)
            }}
          >
            {new Date(r.at).toLocaleString()}
            <small>
              v{r.revision} · {r.source} · {r.actor.slice(0, 10)} {r.merge && '· merged'}
            </small>
            {compare && <span>{r.text?.slice(0, 120).trim() || 'Empty note'}</span>}
          </button>
        )
      })}
      {!end && item.revision > 0 && (
        <button disabled={busy} onClick={() => load(rows.at(-1)?.revision)}>
          {busy ? 'Loading…' : error ? 'Retry' : 'Older versions'}
        </button>
      )}
    </>
  )
  if (compare)
    return (
      <aside className="context history-panel" aria-label="Version history">
        <div className="tabs">
          <strong>Version history</strong>
          <button disabled={!rows.length} onClick={compare}>
            Compare
          </button>
          <button className="icon" title="Close panel" onClick={close}>
            <X size={16} />
          </button>
        </div>
        <div className="context-body outline">
          <p>
            {item.revision
              ? 'Choose a version to restore its text as a new edit to this note.'
              : 'History appears after the first sync.'}
          </p>
          {error && <div role="alert">{error}</div>}
          {list}
        </div>
      </aside>
    )
  return (
    <Modal title="Version history" close={close} wide>
      {error && <p role="alert">{error}</p>}
      <div className="versions">
        <aside>{list}</aside>
        {row && (
          <section>
            <strong>{row.path}</strong>
            <p>{row.merge}</p>
            {row.alternative !== undefined && (
              <label className="row">
                <input
                  type="checkbox"
                  checked={alternative}
                  onChange={(e) => setAlternative(e.target.checked)}
                />
                Review automatic merge · alternative
              </label>
            )}
            {row.kind === 'note' && (
              <pre>
                {changes
                  ? changes.map((part, i) =>
                      part.removed ? (
                        <del key={i}>{part.value}</del>
                      ) : part.added ? (
                        <ins key={i}>{part.value}</ins>
                      ) : (
                        part.value
                      ),
                    )
                  : text}
              </pre>
            )}
            <button className="primary" disabled={busy} onClick={() => restore(row)}>
              Restore as new version
              <ChevronRight size={15} />
            </button>
          </section>
        )}
      </div>
    </Modal>
  )
}
