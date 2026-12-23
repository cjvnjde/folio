import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FakeServer, session } from './testing'
import { Client } from './useVault'

const clients: Client[] = []

function open(s = session(crypto.randomUUID())) {
  const client = new Client(s)
  client.start()
  clients.push(client)
  return client
}
const status = (client: Client, wanted: string) =>
  vi.waitFor(() => expect(client.snapshot().status).toBe(wanted), { timeout: 2000, interval: 5 })

/** A client with a note open that has seen everything the server has. */
async function writing(server: FakeServer, id: string, s = server.session) {
  const client = open(s)
  await status(client, 'Synced')
  await client.snapshot().open(id)
  expect(client.snapshot().doc?.id).toBe(id)
  return client
}

beforeEach(() => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout }))
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
  vi.stubGlobal('location', { reload: vi.fn() })
  vi.stubGlobal('navigator', { onLine: true, locks: navigator.locks })
})
afterEach(() => {
  for (const client of clients.splice(0)) client.stop()
  vi.unstubAllGlobals()
})

it('searches and lists tags while an open note is gone for good on the server', async () => {
  const server = new FakeServer(session('purged-search'), { 'A.md': 'one', 'B.md': 'two #tag' })
  const client = await writing(server, 'A.md')
  server.purge('A.md')
  // The device learns about it while the owner goes on typing.
  let typed = false
  server.intercept = (path) => {
    if (typed || !path.startsWith('/api/changes')) return
    typed = true
    client.snapshot().edit('one more')
    return undefined
  }
  await client.snapshot().sync()
  await client.snapshot().sync()
  await status(client, 'Needs recovery')
  server.intercept = (path) =>
    path.startsWith('/api/search') || path === '/api/tags' ? Response.json([]) : undefined
  expect(await client.snapshot().search('two', '')).toEqual({ hits: [], partial: false })
  expect(await client.snapshot().tags()).toEqual({ tags: [], partial: false })
  expect(client.snapshot().recovery?.path).toBe('A.md')
})
