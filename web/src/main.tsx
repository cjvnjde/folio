import { lazy, Suspense, useEffect, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'
import { getSession, statusOf } from './api'
import { registerServiceWorker } from './app/serviceWorker'
import { chosenTheme, showTheme } from './ui/theme'
import { forgetSession, remember, remembered, sameSession, type Session } from './session/session'
import { SignIn } from './session/SignIn'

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

const App = lazy(async () => {
  try {
    const workspace = await import('./app/App')
    registerServiceWorker()
    return workspace
  } catch {
    return { default: WorkspaceUnavailable }
  }
})
const opening = (
  <div className="loading" role="status">
    Opening Folio…
  </div>
)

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
