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
export function Versions({ item, vault, close }: { item: Entry; vault: Vault; close: () => void }) {
  const [rows, setRows] = useState<Revision[]>([]),
    [index, setIndex] = useState(0),
    [error, setError] = useState(''),
    [alternative, setAlternative] = useState(false)
  const [busy, setBusy] = useState(false)
  const [end, setEnd] = useState(false)
  async function load(before = 0) {
    setBusy(true)
    try {
      const page = await api<Revision[]>(`/api/files/${item.id}/history?before=${before}`)
      setRows((previous) => (before ? [...previous, ...page] : page))
      setEnd(!page.length || page.at(-1)?.revision === 1)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void load()
  }, [item.id])
  const row = rows[index],
    text = alternative ? row?.alternative : row?.text
  const changes = useMemo(
    () => diffLines(vault.doc?.text ?? '', text ?? '', { timeout: 300 }),
    [vault.doc?.text, text],
  )
  async function restore() {
    try {
      if (alternative && text !== undefined) {
        if (vault.doc?.id !== item.id) throw new Error('Open this note before restoring')
        vault.edit(text)
        await vault.flush()
      } else await vault.restore(item.id, row.revision)
      close()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <Modal title="Version history" close={close} wide>
      {error && <p role="alert">{error}</p>}
      <div className="versions">
        <aside>
          {rows.map((r, i) => (
            <button
              key={r.revision}
              aria-pressed={index === i}
              onClick={() => {
                setIndex(i)
                setAlternative(false)
              }}
            >
              {new Date(r.at).toLocaleString()}
              <small>
                {r.source} · {r.actor.slice(0, 10)} {r.merge && '· merged'}
              </small>
            </button>
          ))}
          {!end && (
            <button disabled={busy} onClick={() => load(rows.at(-1)?.revision)}>
              {busy ? 'Loading…' : 'Older versions'}
            </button>
          )}
        </aside>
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
            <button className="primary" onClick={restore}>
              Restore as new version
              <ChevronRight size={15} />
            </button>
          </section>
        )}
      </div>
    </Modal>
  )
}
