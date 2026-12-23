import { lazy, Suspense, useEffect, useLayoutEffect, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, Eye, EyeOff, LockKeyhole } from 'lucide-react'
import { Button } from '@base-ui/react/button'
import './style.css'
import { getSession, signIn, statusOf } from './api'
import { chosenTheme, showTheme } from './theme'
import { forgetSession, remember, remembered, sameSession, type Session } from './session'

// A deployment can replace the workspace bundle while the sign-in page is open.
function WorkspaceUnavailable() {
  return (
    <div className="loading">
      <div>
        <p role="alert">Couldn’t load the workspace. Check your connection and reload.</p>
        <button className="primary" onClick={() => location.reload()}>
          Reload Folio
        </button>
      </div>
    </div>
  )
}

const App = lazy(() => import('./App').catch(() => ({ default: WorkspaceUnavailable })))
const opening = (
  <div className="loading" role="status">
    Opening Folio…
  </div>
)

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
  const [trusted, setTrusted] = useState(relogin?.trusted ?? true)
  const [visible, setVisible] = useState(false)
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const password = String(new FormData(e.currentTarget).get('password') ?? '')
    try {
      const next: Session = { ...(await signIn(password, trusted)), trusted }
      if (relogin && !sameSession(relogin, next))
        throw new Error('This is a different device or vault. Export pending work before switching.')
      if (trusted) remember(next)
      else forgetSession()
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
        <label htmlFor="password">Password</label>
        <div className="password">
          <LockKeyhole size={16} />
          <input
            id="password"
            autoFocus
            name="password"
            type={visible ? 'text' : 'password'}
            autoComplete="current-password"
            required
          />
          <Button
            type="button"
            className="icon absolute right-2 top-1/2 -translate-y-1/2"
            aria-label={visible ? 'Hide password' : 'Show password'}
            onClick={() => setVisible(!visible)}
          >
            {visible ? <EyeOff /> : <Eye />}
          </Button>
        </div>
        {!relogin && (
          <label className="row">
            <input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />
            Keep me signed in
          </label>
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
  useLayoutEffect(() => {
    if (session) return
    const system = matchMedia('(prefers-color-scheme: dark)')
    const apply = () => showTheme((chosenTheme() ?? (system.matches ? 'dark' : 'light')) === 'dark')
    apply()
    system.addEventListener('change', apply)
    return () => system.removeEventListener('change', apply)
  }, [session])
  useEffect(() => {
    getSession(remembered() ? AbortSignal.timeout(4000) : undefined)
      .then((active) => {
        const next: Session = { ...active, trusted: sameSession(remembered(), active) }
        if (next.trusted) remember(next)
        setSession(next)
      })
      .catch((error) => setSession(statusOf(error) === 401 ? null : remembered()))
  }, [])
  if (session === undefined) return opening
  if (!session) return <SignIn onLogin={setSession} />
  return (
    <Suspense fallback={opening}>
      <App
        key={`${session.vaultId}:${session.ownerId}:${session.deviceId}:${session.trusted}`}
        session={session}
        signIn={() => setLogin(true)}
        signOut={() => {
          forgetSession()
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
    </Suspense>
  )
}
createRoot(document.getElementById('root')!).render(<Root />)
