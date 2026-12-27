// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WordsChange } from '../api'
import type { Session } from '../session/session'
import { OwnWords } from './ownWords'

// A server with words, which can be out of reach.
const server = { words: new Set<string>(), online: true, asked: 0 }
beforeEach(() => {
  Object.assign(server, { words: new Set(['Folio']), online: true, asked: 0 })
  vi.stubGlobal('fetch', async (_: string, { body }: RequestInit) => {
    server.asked++
    if (!server.online) throw new TypeError('offline')
    const { add = [], remove = [] } = body ? (JSON.parse(body as string) as WordsChange) : {}
    for (const word of add) server.words.add(word)
    for (const word of remove) server.words.delete(word)
    return Response.json({ words: [...server.words] })
  })
})
afterEach(() => vi.unstubAllGlobals())

let owner = 0
const session = (trusted: boolean) => ({ ownerId: `owner${owner++}`, vaultId: 'vault', trusted }) as Session

it('gives the words of the server, in every form that they make right', async () => {
  const own = new OwnWords(session(false))
  const stop = own.start()
  await vi.waitFor(() => expect(own.has('Folio')).toBe(true))
  own.add('zettel')
  expect(['Folio’s', "Folio's", 'zettel', 'Zettel', 'zettel’s'].filter((word) => !own.has(word))).toEqual([])
  // A name is only right with its capital.
  expect(own.has('folio')).toBe(false)
  expect(own.entry('Zettel’s')).toBe('zettel')
  stop()
})

it('keeps a change on a trusted device until the server has it', async () => {
  const device = session(true)
  const own = new OwnWords(device)
  own.start()()
  await vi.waitFor(() => expect(own.has('Folio')).toBe(true))
  server.online = false
  own.add('offline')
  own.remove('Folio')
  expect([own.has('offline'), own.has('Folio')]).toEqual([true, false])
  await vi.waitFor(() => expect(server.asked).toBeGreaterThan(1))

  // The page was closed and is opened again.
  const later = new OwnWords(device)
  const updates = vi.fn()
  later.watch(updates)
  const stop = later.start()
  await vi.waitFor(() => expect(later.has('offline')).toBe(true))
  expect(later.has('Folio')).toBe(false)
  expect(server.words).toEqual(new Set(['Folio']))
  server.online = true
  await vi.waitFor(() => {
    window.dispatchEvent(new Event('online'))
    expect(server.words).toEqual(new Set(['offline']))
  })
  expect(updates).toHaveBeenCalled()
  stop()
})

it('keeps what two tabs changed without the server', async () => {
  const device = session(true)
  server.online = false
  new OwnWords(device).add('one')
  new OwnWords(device).add('two')
  const later = new OwnWords(device)
  later.start()()
  await vi.waitFor(() => expect([later.has('one'), later.has('two')]).toEqual([true, true]))
})

it('sends what changed while a request was on its way', async () => {
  const own = new OwnWords(session(false))
  own.add('one')
  own.add('two')
  own.remove('one')
  await vi.waitFor(() => expect(server.words).toEqual(new Set(['Folio', 'two'])))
  expect([own.has('one'), own.has('two')]).toEqual([false, true])
})
