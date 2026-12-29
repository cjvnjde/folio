import { Suspense, useEffect, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'
import { getSession, revokeSession, statusOf } from './api'
import { registerServiceWorker } from './app/serviceWorker'
import { loadVim } from './editor/typing/vim'
import { lazyPart } from './lib/lazyPart'
import { ErrorBoundary } from './ui/ErrorBoundary'
import { chosenTheme, showTheme } from './ui/theme'
import { forgetSession, remember, remembered, sameSession, type Session } from './session/session'
import { SignIn, SignInAgain } from './session/SignIn'
import { latestState, openState } from './sync/appState'
import { clearDevice } from './sync/device'
import { keepTakes } from './voice/takes'

// A deployment can replace the workspace bundle while the sign-in page is open.
let loaded: typeof import('./app/App').default | undefined
const load = async () => (loaded ??= (await import('./app/App')).default)
const opened = (App: Awaited<ReturnType<typeof load>>) => {
  registerServiceWorker()
  return App
}
const App = lazyPart(() => (loaded ? opened(loaded) : load().then(opened)))

// It is large, so it downloads ahead: while the server says who is signed in, or while the
// owner types the password. A download that fails is tried again when it is shown.
const prepare = () => load().catch(() => {})
const known = remembered()
if (known) {
  void prepare()
  void withVim(known)
}
const asked = getSession(known ? AbortSignal.timeout(4000) : undefined)

// An editor without them says that they did not load.
async function withVim(session: Session | null) {
  if (session?.vimMode) await loadVim().catch(() => {})
  return session
}

// The app opens as it was left on the last device, so nothing moves once it is there.
function asLeft(session: Session) {
  openState(session)
  return latestState(session)
}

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
      await clearDevice(session, keepTakes)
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
    void asked
      .then((active) => {
        const next: Session = { ...active, trusted: sameSession(remembered(), active) }
        if (next.trusted) remember(next)
        return [next, asLeft(next)] as const
      })
      .catch((error) => {
        const next = statusOf(error) === 401 ? null : remembered()
        if (next) openState(next)
        return [next, undefined] as const
      })
      .then(async ([next, left]) => {
        // React would hold a page back that comes shortly after the message of its Suspense.
        if (next) await Promise.all([left, prepare(), withVim(next)])
        setSession(next)
      })
  }, [])
  useEffect(() => {
    if (session === null) void prepare()
  }, [session])
  if (session === undefined) return opening
  async function enter(next: Session) {
    await admit(next)
    await Promise.all([asLeft(next), withVim(next)])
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
      {login && <SignInAgain session={session} onLogin={enter} close={() => setLogin(false)} />}
    </Suspense>
  )
}
createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <Root />
  </ErrorBoundary>,
)
