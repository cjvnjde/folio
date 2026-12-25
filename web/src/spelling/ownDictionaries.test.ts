// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Dictionary, DictionaryFiles, NewDictionary } from '../api'
import type { Session } from '../session/session'
import { OwnDictionaries } from './ownDictionaries'

// A server with dictionaries, which can be out of reach.
const server = { all: new Map<string, NewDictionary>(), online: true, asked: [] as string[] }
const files: DictionaryFiles = { rules: 'SET UTF-8', words: '1\nMinze' }
beforeEach(() => {
  Object.assign(server, { all: new Map([['de', { name: 'German', ...files }]]), online: true, asked: [] })
  vi.stubGlobal('fetch', async (path: string, { method = 'GET', body }: RequestInit) => {
    if (!server.online) throw new TypeError('offline')
    const id = path.split('/')[3]
    server.asked.push(`${method} ${id ?? ''}`.trim())
    if (method === 'DELETE') return Response.json({ ok: server.all.delete(id) })
    if (method === 'POST') {
      const added = JSON.parse(body as string) as NewDictionary
      server.all.set(added.name.toLowerCase(), added)
      return Response.json({ id: added.name.toLowerCase(), name: added.name })
    }
    if (!id) return Response.json([...server.all].map(([id, { name }]) => ({ id, name })))
    const { rules, words } = server.all.get(id)!
    return Response.json({ rules, words })
  })
})
afterEach(() => vi.unstubAllGlobals())

let owner = 0
const session = (trusted: boolean) => ({ ownerId: `owner${owner++}`, vaultId: 'vault', trusted }) as Session
const names = (list?: Dictionary[]) => list?.map(({ name }) => name)

it('lists the dictionaries of the server by name, and changes them there', async () => {
  const own = new OwnDictionaries(session(false))
  const updates = vi.fn()
  own.watch(updates)
  const stop = own.start()
  await vi.waitFor(() => expect(names(own.list)).toEqual(['German']))
  await own.add('Finnish', files)
  expect(names(own.list)).toEqual(['Finnish', 'German'])
  await own.remove('de')
  expect(names(own.list)).toEqual(['Finnish'])
  expect([...server.all.keys()]).toEqual(['finnish'])
  expect(updates).toHaveBeenCalledTimes(3)
  stop()
})

it('does not take an old answer for a new one', async () => {
  const own = new OwnDictionaries(session(false))
  let resolve!: (answer: Response) => void
  const promise = new Promise<Response>((done) => (resolve = done))
  const answer = globalThis.fetch
  vi.stubGlobal('fetch', () => promise)
  own.start()()
  await Promise.resolve()
  await Promise.resolve()
  vi.stubGlobal('fetch', answer)
  await own.add('Finnish', files)
  resolve(Response.json([]))
  await new Promise((resolve) => setTimeout(resolve))
  expect(names(own.list)).toEqual(['Finnish'])
})

it('keeps what a trusted device uses, until the dictionary is removed somewhere', async () => {
  const device = session(true)
  const own = new OwnDictionaries(device)
  own.start()()
  await vi.waitFor(() => expect(own.list).toHaveLength(1))
  expect(await own.files('de')).toEqual(files)

  // The page is opened again without a connection.
  server.online = false
  const later = new OwnDictionaries(device)
  const stop = later.start()
  await vi.waitFor(() => expect(names(later.list)).toEqual(['German']))
  await vi.waitFor(async () => expect(await later.files('de')).toEqual(files))

  server.online = true
  server.all.clear()
  window.dispatchEvent(new Event('online'))
  await vi.waitFor(() => expect(later.list).toEqual([]))
  server.online = false
  await vi.waitFor(() => expect(later.files('de')).rejects.toThrow())
  stop()
})

it('asks a trusted device first', async () => {
  const own = new OwnDictionaries(session(true))
  await own.files('de')
  await vi.waitFor(async () => {
    server.asked = []
    await own.files('de')
    expect(server.asked).toEqual([])
  })
})
