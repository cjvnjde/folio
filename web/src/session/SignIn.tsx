import { useState, type FormEvent } from 'react'
import { ArrowRight, Eye, EyeOff, LockKeyhole } from 'lucide-react'
import { Button } from '@base-ui/react/button'
import { signIn } from '../api'
import { errorMessage } from '../lib/errors'
import { forgetSession, remember, sameSession, type Session } from './session'

export function SignIn({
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
      setError(errorMessage(e))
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
