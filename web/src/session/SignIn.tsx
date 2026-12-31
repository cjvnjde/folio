import { useState, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, Eye, EyeOff, LockKeyhole } from 'lucide-react'
import { Button } from '@base-ui/react/button'
import { signIn } from '../api'
import { home } from '../vault/address'
import { errorMessage } from '../lib/errors'
import { Modal } from '../ui/Modal'
import { sameSession, type Session } from './session'

/** Can still refuse the session. The owner sees why and can try again. */
type OnLogin = (session: Session) => Promise<void>

/** The page of someone who is not signed in. */
export function SignIn({ onLogin }: { onLogin: OnLogin }) {
  const [trusted, setTrusted] = useState(true)
  return (
    <div className="signin">
      <PasswordForm
        trusted={trusted}
        onLogin={onLogin}
        heading={
          <>
            <div className="brand">
              <img width="34" height="34" src={home + 'folio.svg'} alt="" />
              Folio
            </div>
            <h1>Open your workspace</h1>
          </>
        }
      >
        <label className="row">
          <input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />
          Keep me signed in
        </label>
      </PasswordForm>
    </div>
  )
}

/** Over the workspace, after its session has ended. */
export function SignInAgain({
  session,
  onLogin,
  close,
}: {
  session: Session
  onLogin: OnLogin
  close: () => void
}) {
  return (
    <Modal title="Sign in to sync" close={close}>
      <PasswordForm
        trusted={session.trusted}
        onLogin={async (next) => {
          if (!sameSession(session, next))
            throw new Error('This is a different device or vault. Export pending work before switching.')
          await onLogin(next)
        }}
        later={
          <button type="button" onClick={close}>
            Keep working offline
          </button>
        }
      />
    </Modal>
  )
}

function PasswordForm({
  trusted,
  onLogin,
  heading,
  children,
  later,
}: {
  trusted: boolean
  onLogin: OnLogin
  heading?: ReactNode
  children?: ReactNode
  // Beside the main button.
  later?: ReactNode
}) {
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [visible, setVisible] = useState(false)
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const password = e.currentTarget.password.value as string
    try {
      await onLogin({ ...(await signIn(password, trusted)), trusted })
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="signin-form" onSubmit={login}>
      {heading}
      <label htmlFor="password">Password</label>
      <div className="password">
        <LockKeyhole size={16} />
        <input
          id="password"
          autoFocus
          data-focus
          name="password"
          type={visible ? 'text' : 'password'}
          autoComplete="current-password"
          required
        />
        <Button
          type="button"
          className="icon absolute right-2 top-1/2 -translate-y-1/2"
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
          title={visible ? 'Hide password' : 'Show password'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setVisible(!visible)}
        >
          {visible ? <EyeOff /> : <Eye />}
        </Button>
      </div>
      {children}
      {error && <p role="alert">{error}</p>}
      <footer>
        {later}
        <button className="primary" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'} <ArrowRight size={17} />
        </button>
      </footer>
    </form>
  )
}
