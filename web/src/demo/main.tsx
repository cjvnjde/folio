// The demo on the website: the app as it is, but this page answers it in place of a server.
import { createRoot } from 'react-dom/client'
import { words } from 'virtual:sample-vault'
import '../style.css'
import { readStored } from '../lib/storage'
import type { Session } from '../session/session'
import { openState } from '../sync/appState'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { findPage, pageAddress, pageIn } from '../vault/address'
import { firstNote, sampleChanges, sampleFiles } from './sample'
import { DemoServer } from './server'

// Not trusted, so nothing of the vault is kept in this browser.
const session: Session = {
  ownerId: 'demo',
  vaultId: 'demo',
  deviceId: 'demo',
  vaultName: 'Folio demo',
  trusted: false,
  ai: {
    configured: false,
    endpoint: '',
    model: '',
    models: {},
    imageModel: '',
    imageModels: [],
    voiceModel: '',
    wordsModel: '',
  },
  // What was chosen on the website, which is at the same address.
  theme: (['light', 'dark'] as const).find((theme) => theme === readStored('starlight-theme')) ?? 'system',
  vimMode: false,
  assets: '',
  uploadLimit: 100 * 1024 ** 2,
  serverTime: new Date().toISOString(),
}

/** Lets the app ask this server. Everything else still goes to the network. */
function serve(server: DemoServer) {
  const load = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    if (typeof input !== 'string' || !input.startsWith('/api/')) return load(input, init)
    init?.signal?.throwIfAborted()
    return server.answer(input, init)
  }
  // Nobody else changes the vault, so there is nothing to listen to.
  Reflect.deleteProperty(window, 'EventSource')
  // There is no need to stay for changes that a moment later were "synced".
  window.addEventListener('beforeunload', (event) => event.stopImmediatePropagation())
}

async function open() {
  openState(session)
  // The welcome page has two more words that no dictionary knows.
  const server = new DemoServer(session, [...words, 'Ctrl', 'callouts'])
  const app = import('../app/App')
  await server.fill(sampleFiles())
  for (const change of await sampleChanges()) await server.apply(change)
  // The address can name a note of the last visit, which is gone.
  if (!findPage(pageIn(location) ?? '', server.entries)) {
    const start = server.entries.find(({ path }) => path === firstNote)!
    history.replaceState(null, '', pageAddress(start, server.entries))
  }
  serve(server)
  return (await app).default
}

const root = createRoot(document.getElementById('root')!)
root.render(
  <div className="loading" role="status">
    Opening Folio…
  </div>,
)
const App = await open()
root.render(
  <ErrorBoundary>
    <App session={session} signIn={() => {}} signOut={() => {}} />
  </ErrorBoundary>,
)
