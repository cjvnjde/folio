import { Suspense, useEffect, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'
import { getSession, revokeSession, statusOf } from './api'
import { registerServiceWorker } from './app/serviceWorker'
import { lazyPart } from './lib/lazyPart'
import { ErrorBoundary } from './ui/ErrorBoundary'
import { chosenTheme, showTheme } from './ui/theme'
import { forgetSession, remember, remembered, sameSession, type Session } from './session/session'
import { SignIn } from './session/SignIn'
import { clearDevice } from './sync/device'

// A deployment can replace the workspace bundle while the sign-in page is open.
const App = lazyPart(async () => {
  const { default: App } = await import('./app/App')
  registerServiceWorker()
  return App
})
const opening = (
  <div className="loading" role="status">
    Opening Folio…
  </div>
)

// Settles what this device keeps before a new session opens the vault. When it
// cannot, nobody is signed in.
async function admit(session: Session) {
  try {
    if (!session.trusted) {
      await clearDevice(session)
      forgetSession()
    } else if (!remember(session)) {
      throw new Error('This browser cannot keep you signed in. Clear “Keep me signed in” and try again.')
    }
  } catch (error) {
    await revokeSession()
    throw error
  }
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
  async function enter(next: Session) {
    await admit(next)
    setSession(next)
    setLogin(false)
  }
  if (!session) return <SignIn onLogin={enter} />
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
          <SignIn relogin={session} onLogin={enter} onClose={() => setLogin(false)} />
        </div>
      )}
    </Suspense>
  )
}
createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <Root />
  </ErrorBoundary>,
)
