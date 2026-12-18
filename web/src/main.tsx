import { useEffect, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, LockKeyhole } from 'lucide-react'
import './style.css'
import { api } from './api'
import App from './App'
import type { Session } from './types'

const key = 'folio.trusted'
function remembered(): Session | null {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null')
  } catch {
    return null
  }
}
function same(a: Session | null, b: Session) {
  return a?.ownerId === b.ownerId && a?.vaultId === b.vaultId && a?.deviceId === b.deviceId
}
function SignIn({
  onLogin,
  relogin,
  onClose,
}: {
  onLogin: (session: Session) => void
  relogin?: Session
  onClose?: () => void
}) {
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [trusted, setTrusted] = useState(!!remembered())
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const password = new FormData(e.currentTarget).get('password')
    try {
      const next = await api<Session>('/api/session', {
        method: 'POST',
        body: JSON.stringify({ password }),
      })
      if (relogin && !same(relogin, next))
        throw new Error('This is a different device or vault. Export pending work before switching.')
      next.trusted = relogin?.trusted ?? trusted
      if (next.trusted) localStorage.setItem(key, JSON.stringify(next))
      onLogin(next)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="signin">
      <form onSubmit={login}>
        <div className="brand">
          <img width="34" height="34" src="/folio.svg" alt="" />
          Folio
        </div>
        <h1>{relogin ? 'Sign in to sync' : 'Open your workspace'}</h1>
        <p className="muted">
          {relogin
            ? 'Your local changes will stay here until you reconnect.'
            : 'Enter the owner password to access your private vault.'}
        </p>
        <label htmlFor="password">Password</label>
        <div className="password">
          <LockKeyhole size={16} />
          <input
            id="password"
            autoFocus
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        </div>
        {!relogin && (
          <>
            <label className="row">
              <input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />{' '}
              Trust this browser for offline work
            </label>
            {trusted && (
              <small>
                Anyone with access to this browser profile can read cached notes. Clearing browser data
                can erase unsynced work.
              </small>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'} <ArrowRight size={17} />
        </button>
        {onClose && (
          <button type="button" onClick={onClose}>
            Keep working offline
          </button>
        )}
      </form>
    </div>
  )
}

function Root() {
  const [session, setSession] = useState<Session | null>(),
    [login, setLogin] = useState(false)
  useEffect(() => {
    api<Session>('/api/session')
      .then((s) => setSession({ ...s, trusted: same(remembered(), s) }))
      .catch((e) => setSession(e.status === 401 ? null : remembered()))
  }, [])
  if (session === undefined) return <div className="loading">Opening Folio…</div>
  if (!session) return <SignIn onLogin={setSession} />
  return (
    <>
      <App
        key={`${session.vaultId}:${session.ownerId}:${session.deviceId}:${session.trusted}`}
        session={session}
        signIn={() => setLogin(true)}
        trust={() => {
          const next = { ...session, trusted: true }
          localStorage.setItem(key, JSON.stringify(next))
          setSession(next)
        }}
        signOut={() => {
          localStorage.removeItem(key)
          history.replaceState(null, '', '/')
          document.title = 'Folio'
          setSession(null)
        }}
      />
      {login && (
        <div className="scrim">
          <SignIn
            relogin={session}
            onLogin={(next) => {
              setSession(next)
              setLogin(false)
            }}
            onClose={() => setLogin(false)}
          />
        </div>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<Root />)
