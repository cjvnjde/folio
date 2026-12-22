import { createPortal } from 'react-dom'
import { renderVersion } from './editor/render'
import { PropertyList } from './editor/PropertyTable'
import { excerpt } from './properties'
import { historyBranches } from './history'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { diffLines } from 'diff'
import { Check, GitBranch, X } from 'lucide-react'
import { api } from './api'
import { closeOnBackdrop } from './backdrop'
import type { EditorProps, Entry, Revision, Vault } from './types'

// A dialog that gets more or less content grows to its new height instead of
// jumping there. This runs after layout and before the browser paints.
function smoothHeight(dialog: HTMLDialogElement) {
  let motion: Animation | undefined
  let height = dialog.offsetHeight,
    screen = innerHeight
  const observer = new ResizeObserver(() => {
    const from = motion?.playState === 'running' ? dialog.offsetHeight : height
    motion?.cancel()
    height = dialog.offsetHeight
    const resized = screen !== innerHeight
    screen = innerHeight
    if (resized || Math.abs(height - from) < 2) return
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    motion = dialog.animate(
      [
        { height: from + 'px', overflow: 'hidden' },
        { height: height + 'px', overflow: 'hidden' },
      ],
      { duration: 180, easing: 'cubic-bezier(.2,.75,.25,1)' },
    )
  })
  observer.observe(dialog.firstElementChild!)
  return () => observer.disconnect()
}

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
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    const release = closeOnBackdrop(dialog, () => latest.current())
    const settle = smoothHeight(dialog)
    return () => {
      release()
      settle()
      dialog.close()
    }
  }, [])
  return (
    <dialog
      className={'dialog folio-dialog' + (wide ? ' large' : '')}
      aria-label={title}
      ref={ref}
      onCancel={close}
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

type RenderOptions = { dark: boolean; onLink: EditorProps['onLink']; vault: Vault }
function VersionContent({ row, text, vault, dark, onLink }: RenderOptions & { row: Revision; text: string }) {
  const host = useRef<HTMLDivElement>(null)
  const { entries, assetURL, read } = vault
  const link = useRef(onLink)
  link.current = onLink
  useEffect(
    () =>
      renderVersion(host.current!, {
        doc: { ...row, text, threads: [] },
        dark,
        entries,
        assetURL,
        read,
        onLink: (...args) => link.current(...args),
      }),
    [row, text, dark, entries, assetURL, read],
  )
  return (
    <>
      <PropertyList text={text} />
      <div className="fr-widget" ref={host} />
    </>
  )
}

export function Versions({
  item,
  vault,
  close,
  previewHost,
  dark,
  onLink,
}: {
  item: Entry
  close: () => void
  previewHost?: HTMLElement | null
} & RenderOptions) {
  const sidebar = previewHost !== undefined
  const [rows, setRows] = useState<Revision[]>([])
  const [selected, select] = useState<Revision>()
  const [mode, setMode] = useState<'preview' | 'source' | 'compare'>(sidebar ? 'preview' : 'compare')
  const [alternative, setAlternative] = useState(false)
  const [error, setError] = useState('')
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
    } catch (e) {
      if (!signal.aborted) setError((e as Error).message)
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }
  // Keep a preview stable even while the live editor receives new revisions.
  const revision = selected || !sidebar ? undefined : item.revision
  useEffect(() => {
    if (item.revision > 0 && (!sidebar || !selected)) void load()
    return () => request.current?.abort()
  }, [item.id, revision])
  const branches = useMemo(() => historyBranches(rows), [rows])
  const row = selected ?? (sidebar ? undefined : rows[0])
  const text = (alternative ? row?.alternative : row?.text) ?? ''
  const current = vault.doc?.id === item.id ? vault.doc.text : ''
  const changes = useMemo(
    () => (row && mode === 'compare' ? diffLines(current, text, { timeout: 300 }) : undefined),
    [mode, row, current, text],
  )
  async function restore(version: Revision) {
    setBusy(true)
    setError('')
    try {
      if (alternative) {
        if (vault.doc?.id !== item.id) throw new Error('Open this note before restoring')
        vault.edit(text)
        await vault.flush()
      } else await vault.restore(item.id, version)
      close()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  function choose(version?: Revision) {
    select(version)
    setAlternative(false)
    if (!version) setMode('preview')
  }
  function choice(r: Revision) {
    const date = new Date(r.at)
    return (
      <button
        key={r.revision}
        aria-pressed={r.revision === row?.revision}
        disabled={busy}
        onClick={() => choose(r)}
      >
        {date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} ·{' '}
        {date.toLocaleTimeString()}
        <small title={r.actor}>
          v{r.revision} · {r.revision === item.revision ? 'Current' : r.source} {r.merge && '· merged'}
        </small>
        {sidebar && <span>{excerpt(r.text ?? '')}</span>}
      </button>
    )
  }
  const list = (
    <>
      {branches.map(({ parent, groups }) => {
        const origin = parent && rows.find((r) => r.revision === parent)
        const tip = groups[0][0].revision
        return (
          <div key={tip} className={branches.length > 1 ? 'history-branch' : undefined}>
            {(!!parent || branches.length > 1) && (
              <div className="history-fork">
                <GitBranch size={14} />
                {parent ? (
                  <>
                    Branch from{' '}
                    {origin ? (
                      <button disabled={busy} onClick={() => choose(origin)}>
                        v{parent}
                      </button>
                    ) : (
                      'v' + parent
                    )}
                  </>
                ) : groups.at(-1)?.at(-1)?.revision === 1 ? (
                  'Original branch'
                ) : (
                  'Earlier edits'
                )}
              </div>
            )}
            {groups.map((group) => (
              <div className="history-group" key={group[0].revision}>
                {choice(group[0])}
                {group.length > 1 && (
                  <details>
                    <summary>
                      {group.length - 1} earlier {group.length === 2 ? 'save' : 'saves'}
                    </summary>
                    {group.slice(1).map(choice)}
                  </details>
                )}
              </div>
            ))}
          </div>
        )
      })}
      {!end && item.revision > 0 && (
        <button disabled={busy} onClick={() => load(rows.at(-1)?.revision)}>
          {busy ? 'Loading…' : error ? 'Retry' : 'Older versions'}
        </button>
      )}
    </>
  )
  const preview = row && (
    <section className="history-preview" aria-label="Version preview">
      <header>
        {sidebar && <button onClick={() => choose()}>Back</button>}
        <strong>v{row.revision}</strong>
        {row.kind === 'note' && (
          <>
            <button
              aria-pressed={mode === 'source'}
              onClick={() => setMode(mode === 'source' ? 'preview' : 'source')}
            >
              Source
            </button>
            <button
              aria-pressed={mode === 'compare'}
              onClick={() => setMode(mode === 'compare' ? 'preview' : 'compare')}
            >
              Compare
            </button>
          </>
        )}
        <button
          className="primary"
          disabled={
            busy ||
            (!alternative &&
              !item.deleted &&
              item.revision === row.revision &&
              (row.kind !== 'note' || text === current))
          }
          onClick={() => restore(row)}
        >
          <Check size={15} />
          Apply version
        </button>
      </header>
      <article key={row.revision + '-' + mode}>
        {error && <p role="alert">{error}</p>}
        <h2 title={row.path}>{row.path.split('/').at(-1)?.replace(/\.md$/i, '')}</h2>
        {row.merge && <p>{row.merge}</p>}
        {row.alternative !== undefined && (
          <label className="row">
            <input type="checkbox" checked={alternative} onChange={(e) => setAlternative(e.target.checked)} />
            Review automatic merge · alternative
          </label>
        )}
        {row.kind === 'note' &&
          (mode === 'preview' ? (
            text ? (
              <VersionContent row={row} text={text} vault={vault} dark={dark} onLink={onLink} />
            ) : (
              <p>Empty note</p>
            )
          ) : (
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
          ))}
      </article>
    </section>
  )
  if (sidebar)
    return (
      <>
        <div className="review-header row">
          <h2>Version history</h2>
          {!row && (
            <button
              disabled={!rows.length || busy}
              onClick={() => {
                choose(rows.find((r) => (r.text ?? '') !== current) ?? rows[0])
                setMode('compare')
              }}
            >
              Compare
            </button>
          )}
          <button className="icon" title="Close history" aria-label="Close history" onClick={close}>
            <X />
          </button>
        </div>
        <div className="context-body history-list">
          {!item.revision && <p>History appears after the first sync.</p>}
          {error && !row && <div role="alert">{error}</div>}
          {list}
        </div>
        {previewHost && preview && createPortal(preview, previewHost)}
      </>
    )
  return (
    <Modal title="Version history" close={close} wide>
      {error && !row && <p role="alert">{error}</p>}
      <div className="versions">
        <aside>{list}</aside>
        {preview}
      </div>
    </Modal>
  )
}
