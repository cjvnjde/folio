import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { diffLines } from 'diff'
import { ChevronRight, CloudDownload, GitBranch, LogOut, RefreshCcw, X } from 'lucide-react'
import { api } from './api'
import { getPins } from './sync/storage'
import type { Entry, Revision, Session, Vault } from './types'

export interface Preferences {
  theme: 'light' | 'dark' | 'system'
  wide: boolean
  source: boolean
  left: boolean
  width: number
  preview: boolean
  assets: string
  origins: string[]
  side: 'Comments' | 'Backlinks' | 'Outline' | null
}
interface GitStatus {
  mode: string
  branch: string
  remoteBranch: string
  busy: boolean
  pending: boolean
  lastCheckpoint: string
  head: string
  lastSuccess: string
  error: string
  needsConfirm: boolean
  preview: string[]
  commits: { hash: string; at: string; subject: string }[]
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
function Git() {
  const [status, setStatus] = useState<GitStatus>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  async function refresh(checkpoint = false) {
    setBusy(true)
    setError('')
    try {
      if (checkpoint)
        await api('/api/git/sync', {
          method: 'POST',
          body: JSON.stringify({ confirm: !!status?.needsConfirm }),
        })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      try {
        setStatus(await api<GitStatus>('/api/git/status'))
      } catch (e) {
        setError((e as Error).message)
      }
      setBusy(false)
    }
  }
  useEffect(() => {
    void refresh()
  }, [])
  return (
    <section>
      <h3>
        <GitBranch size={16} /> Git backup
      </h3>
      {status && (
        <>
          <p>
            {status.mode} · {status.branch} ·{' '}
            {status.pending
              ? 'Checkpoint pending'
              : status.lastCheckpoint
                ? new Date(status.lastCheckpoint).toLocaleString()
                : 'No checkpoint yet'}
          </p>
          {status.lastSuccess && (
            <p>Last remote sync: {new Date(status.lastSuccess).toLocaleString()}</p>
          )}
          {status.needsConfirm && (
            <>
              <strong>Confirm first push to a private remote</strong>
              <p>This sends the entire branch history, including attachments and versioned comments.</p>
              <details>
                <summary>Review tracked paths</summary>
                <pre>{status.preview?.join('\n')}</pre>
              </details>
            </>
          )}
          {!!status.commits?.length && (
            <details>
              <summary>Recent checkpoints</summary>
              {status.commits.map((c) => (
                <p key={c.hash}>
                  <code>{c.hash.slice(0, 8)}</code> {c.subject} · {new Date(c.at).toLocaleString()}
                </p>
              ))}
            </details>
          )}
        </>
      )}
      {(error || status?.error) && <p role="alert">{status?.error || error}</p>}
      <div className="row">
        <button className="secondary" onClick={() => refresh(true)} disabled={busy || status?.busy}>
          {status?.needsConfirm ? 'Confirm and push' : status?.error ? 'Retry sync' : 'Checkpoint now'}
        </button>
        <button title="Refresh Git status" className="icon" onClick={() => refresh()}>
          <RefreshCcw />
        </button>
      </div>
    </section>
  )
}
function Storage({
  vault,
  session,
  trust,
  signOut,
}: {
  vault: Vault
  session: Session
  trust: () => void
  signOut: () => void
}) {
  const latest = useRef(vault)
  latest.current = vault
  const [pins, setPins] = useState<string[]>([]),
    [space, setSpace] = useState(''),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [error, setError] = useState('')
  useEffect(() => {
    if (session.trusted) void getPins(session).then((paths) => setPins(paths ?? []))
    void navigator.storage
      ?.estimate()
      .then(({ usage, quota }) =>
        setSpace(
          `${Math.round((usage ?? 0) / 1048576)} of ${Math.round((quota ?? 0) / 1048576)} MB used`,
        ),
      )
  }, [session])
  const folders = vault.entries.filter((e) => e.kind === 'folder' && !e.deleted)
  const bytes = vault.entries.reduce(
    (n, e) =>
      n +
      (!e.deleted && (e.kind === 'note' || pins.some((path) => !path || e.path.startsWith(path + '/')))
        ? e.size
        : 0),
    0,
  )
  async function act(action: 'signout' | 'revoke' | 'trust' | 'offline' | 'sync') {
    setBusy(true)
    setMessage('')
    setError('')
    try {
      if (action === 'offline') {
        const persistent = await navigator.storage?.persist()
        await vault.offline(pins, (done, total) => setMessage(`Downloading ${done} / ${total}`))
        setMessage(`Downloaded for offline use.${persistent ? '' : ' Browser may evict cached data.'}`)
        return
      }
      await vault.flush()
      await vault.sync()
      if (action === 'sync') return
      if (latest.current.pending) {
        setError('Check pending work before continuing. Export if synchronization is unavailable.')
        return
      }
      if (action === 'trust') {
        trust()
        return
      }
      await api('/api/session' + (action === 'revoke' ? '?all=1' : ''), {
        method: 'DELETE',
      })
      await vault.forget()
      signOut()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section>
      <h3>
        <CloudDownload size={16} /> This browser
      </h3>
      <p>
        {vault.status} · {space}
      </p>
      <p>
        Trusted browsers store private notes and drafts without encryption. People with access to this
        browser profile can read them even after remote revocation. Clearing site data can erase unsynced
        work.
      </p>
      {session.trusted ? (
        <>
          <details>
            <summary>Pin attachment folders · {(bytes / 1048576).toFixed(1)} MB total</summary>
            {['', ...folders.map((f) => f.path)].map((path) => (
              <label key={path} className="row">
                <input
                  type="checkbox"
                  checked={pins.includes(path)}
                  onChange={(e) =>
                    setPins(e.target.checked ? [...pins, path] : pins.filter((p) => p !== path))
                  }
                />
                {path || 'All attachments'}
              </label>
            ))}
          </details>
          <button className="secondary" disabled={busy} onClick={() => act('offline')}>
            Make vault available offline
          </button>
        </>
      ) : (
        <button className="secondary" disabled={busy} onClick={() => act('trust')}>
          Trust this browser
        </button>
      )}
      <p>{message}</p>
      {error && <p role="alert">{error}</p>}
      <div className="row">
        <button onClick={() => act('sync')} disabled={busy}>
          Sync now
        </button>
        <button onClick={() => vault.exportPending()}>Export pending work</button>
      </div>
      <div className="row">
        <button disabled={busy} onClick={() => act('signout')}>
          <LogOut size={15} /> Sign out &amp; forget
        </button>
        <button disabled={busy} onClick={() => act('revoke')}>
          Revoke all sessions
        </button>
      </div>
    </section>
  )
}
export function Settings({
  prefs,
  update,
  vault,
  session,
  trust,
  signOut,
  close,
}: {
  prefs: Preferences
  update: (p: Partial<Preferences>) => void
  vault: Vault
  session: Session
  trust: () => void
  signOut: () => void
  close: () => void
}) {
  const [origin, setOrigin] = useState('')
  return (
    <Modal title="Settings" close={close}>
      <div className="settings">
        <section>
          <h3>Editor</h3>
          <label>
            Theme
            <select
              value={prefs.theme}
              onChange={(e) => update({ theme: e.target.value as Preferences['theme'] })}
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          <label>
            Attachment folder
            <select value={prefs.assets} onChange={(e) => update({ assets: e.target.value })}>
              <option value="">Beside note · assets/</option>
              <option value="assets">Vault root · assets/</option>
              {vault.entries
                .filter((e) => e.kind === 'folder' && !e.deleted && e.path !== 'assets')
                .map((e) => (
                  <option key={e.id} value={e.path}>
                    {e.path}
                  </option>
                ))}
            </select>
          </label>
          <label className="row">
            <input
              type="checkbox"
              checked={prefs.wide}
              onChange={(e) => update({ wide: e.target.checked })}
            />
            Full width
          </label>
        </section>
        <section>
          <h3>Assistant</h3>
          <p>
            {session.ai.configured
              ? `${session.ai.model} · ${session.ai.endpoint}`
              : 'Not configured. Set the AI provider on your server.'}
          </p>
          <label className="row">
            <input
              type="checkbox"
              checked={prefs.preview}
              onChange={(e) => update({ preview: e.target.checked })}
            />
            Preview AI edits before applying
          </label>
        </section>
        <section>
          <h3>Remote images</h3>
          <p>Blocked by default. Allowed sites can see your IP address.</p>
          {prefs.origins.map((o) => (
            <div className="row" key={o}>
              {o}
              <button
                className="icon"
                title="Remove origin"
                onClick={() => update({ origins: prefs.origins.filter((x) => x !== o) })}
              >
                <X />
              </button>
            </div>
          ))}
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              const url = new URL(origin)
              if (url.protocol === 'https:' && !url.username && !url.password) {
                update({
                  origins: [...new Set([...prefs.origins, url.origin])],
                })
                setOrigin('')
              }
            }}
          >
            <input
              type="url"
              aria-label="Image origin"
              placeholder="https://images.example.org"
              required
              pattern="https://.+"
              value={origin}
              onChange={(e) => setOrigin(e.target.value)}
            />
            <button className="secondary">Allow</button>
          </form>
        </section>
        <Storage vault={vault} session={session} trust={trust} signOut={signOut} />
        <Git />
      </div>
    </Modal>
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
