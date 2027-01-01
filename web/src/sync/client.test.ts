import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Operation, Thread } from '../api'
import { onLeave } from '../lib/leaving'
import { readStored, store, storedKeys } from '../lib/storage'
import { newChatKey } from '../session/session'
import { clearState, keepState, openState, readState } from './appState'
import { clearSizes, keepSizes, readSizes } from './blockSizes'
import { clearFolds, keepFolds, readFolds } from './folds'
import { namespace, Repository } from './storage'
import { deferred, FakeEvents, FakeServer, freeze, session } from './testing'
import { Client } from './client'

const clients: Client[] = []

function open(s = session(crypto.randomUUID())) {
  const client = new Client(s)
  client.start()
  clients.push(client)
  return client
}
const status = (client: Client, wanted: string) =>
  vi.waitFor(() => expect(client.snapshot().status).toBe(wanted), { interval: 5 })

/** A client with a note open that has seen everything the server has. */
async function writing(server: FakeServer, id: string, s = server.session) {
  const client = open(s)
  await status(client, 'Synced')
  await client.snapshot().open(id)
  expect(client.snapshot().doc?.id).toBe(id)
  return client
}

beforeEach(() => {
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
  vi.stubGlobal('location', { reload: vi.fn() })
  vi.stubGlobal('navigator', { onLine: true, locks: navigator.locks })
  // The app does this before the client starts.
  openState(session('page', false))
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const client of clients.splice(0)) client.stop()
  clearSizes()
  clearFolds()
  clearState()
  vi.unstubAllGlobals()
})

describe('the sizes of blocks', () => {
  const size = { id: 'a', kind: 'embed', from: 0, to: 10, width: 300, height: 0 }
  const place = { kind: 'embed', from: 0, to: 10 }

  it('reach the server after the text that they belong to', async () => {
    const server = new FakeServer(session('sizes', false), { 'A.md': 'one' })
    const client = await writing(server, 'A.md')
    client.snapshot().edit('A.md', '![[a.png]]')
    keepSizes('A.md', [size])
    server.requests.length = 0
    await client.snapshot().sync()
    await vi.waitFor(() =>
      expect(server.sizes).toMatchObject([{ entry: 'A.md', id: 'a', place, size: { width: 300 } }]),
    )
    expect(server.stored).toHaveLength(1)
    const text = server.requests.findIndex((path) => path === '/api/sync')
    expect(text).toBeGreaterThanOrEqual(0)
    expect(server.requests.lastIndexOf('/api/sizes')).toBeGreaterThan(text)
  })

  it('never hold up the notes', async () => {
    const server = new FakeServer(session('sizes-trouble', false), { 'A.md': 'one' })
    server.intercept = (path) =>
      path.startsWith('/api/sizes') ? Response.json({ error: 'Full' }, { status: 500 }) : undefined
    const client = await writing(server, 'A.md')
    keepSizes('A.md', [size])
    await client.snapshot().sync()
    expect(client.snapshot().status).toBe('Synced')
    expect(server.sizes).toHaveLength(0)
    server.intercept = () => undefined
    await client.snapshot().sync()
    expect(server.sizes).toHaveLength(1)
  })

  it('are asked for only when there can be news', async () => {
    const server = new FakeServer(session('sizes-quiet', false), { 'A.md': 'one' })
    const client = await writing(server, 'A.md')
    await client.snapshot().sync()
    server.requests.length = 0
    await client.snapshot().sync()
    expect(server.requests.length).toBeGreaterThan(0)
    expect(server.requests.filter((path) => path.startsWith('/api/sizes'))).toEqual([])
  })

  it('leave this browser with the notes', async () => {
    const server = new FakeServer(session('sizes-sign-out', false), { 'A.md': 'one' })
    const client = await writing(server, 'A.md')
    keepSizes('A.md', [size])
    await client.snapshot().sync()
    await client.snapshot().signOut()
    expect(readSizes('A.md')).toEqual([])
    expect(server.sizes).toHaveLength(1)
  })
})

it('shares what is collapsed, and forgets it here with the notes', async () => {
  const server = new FakeServer(session('folds', false), { 'A.md': 'one' })
  const client = await writing(server, 'A.md')
  keepFolds('A.md', [{ section: 'one', turned: true }])
  await client.snapshot().sync()
  expect(server.folds).toMatchObject([{ entry: 'A.md', section: 'one', turned: true }])
  await client.snapshot().signOut()
  expect(readFolds('A.md').size).toBe(0)
  expect(server.folds).toHaveLength(1)
})

describe('how the owner left the app', () => {
  const left = (server: FakeServer) => server.state.map(({ name, value }) => [name, value])

  it('reaches the server soon after a click, without a pass over the notes', async () => {
    const server = new FakeServer(session('state', false), { 'A.md': 'one' })
    const client = await writing(server, 'A.md')
    server.requests.length = 0
    keepState('sort', 'edited')
    keepState('sidebar', 'chats')
    expect(server.requests).toEqual([])
    await vi.waitFor(() => expect(server.state).toHaveLength(2), { timeout: 2000 })
    expect(server.requests.every((path) => path.startsWith('/api/state'))).toBe(true)
    await client.snapshot().signOut()
    expect(readState('sort')).toBeUndefined()
    expect(server.state).toHaveLength(2)
  })

  it('reaches the server at once when the device is put away, and comes when it is taken up', async () => {
    const server = new FakeServer(session('state-away', false), { 'A.md': 'one' })
    await writing(server, 'A.md')
    const show = (hidden: boolean) => {
      Object.assign(document, { hidden })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    keepState('sort', 'edited')
    show(true)
    await vi.waitFor(() => expect(left(server)).toEqual([['sort', '"edited"']]), { timeout: 300 })
    // The last place in a note is known only when the page goes away.
    keepState('scroll:A.md', { at: 5, gap: 0 })
    await vi.waitFor(() => expect(server.state).toHaveLength(2), { timeout: 300 })
    server.leave({ name: 'sort', value: '"name"' })
    show(false)
    await vi.waitFor(() => expect(readState('sort')).toBe('name'))
  })

  it('never holds up the notes', async () => {
    const server = new FakeServer(session('state-trouble', false), { 'A.md': 'one' })
    server.intercept = (path) =>
      path.startsWith('/api/state') ? Response.json({ error: 'Full' }, { status: 500 }) : undefined
    const client = await writing(server, 'A.md')
    keepState('sort', 'edited')
    await client.snapshot().sync()
    expect(client.snapshot().status).toBe('Synced')
    server.intercept = () => undefined
    await client.snapshot().sync()
    expect(left(server)).toEqual([['sort', '"edited"']])
  })
})

it('syncs although a tab that the browser froze still has the lock', async () => {
  const server = new FakeServer(session('frozen'), { 'A.md': 'one' })
  const frozen = freeze(namespace(server.session))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const client = open(server.session)
  await vi.waitFor(async () => {
    await vi.advanceTimersByTimeAsync(1000)
    expect(client.snapshot().status).toBe('Synced')
  })
  expect(client.snapshot().entries).toHaveLength(1)
  await expect(frozen).rejects.toThrow()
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
    client.snapshot().edit('A.md', 'one more')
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

it('asks the server for links and corrects only the changed note', async () => {
  const notes = { 'A.md': '[[C]]', 'B.md': '[[C]]', 'C.md': '' }
  const server = new FakeServer(session('links'), notes)
  const client = await writing(server, 'A.md')
  const all = vi.spyOn(Repository.prototype, 'allDocuments')
  const link = (path: string) => ({ id: path, path, excerpt: '[[C]]', from: 0 })
  server.intercept = (path) =>
    path === '/api/files/C.md/links'
      ? Response.json({ inbound: [link('B.md'), link('A.md')], outbound: [] })
      : undefined
  client.snapshot().edit('A.md', 'See [[C]]')
  const { hits, partial } = await client.snapshot().links('C.md')
  expect(hits.map(({ id, from }) => [id, from])).toEqual([
    ['A.md', 4],
    ['B.md', 0],
  ])
  expect(partial).toBe(false)
  expect(all).not.toHaveBeenCalled()
})

it('puts typos in an unsent note after what the server finds', async () => {
  const server = new FakeServer(session('typos'), { 'A.md': '', 'B.md': 'risotto' })
  const client = await writing(server, 'A.md')
  const hit = { id: 'B.md', path: 'B.md', excerpt: 'risotto', from: 0 }
  server.intercept = (path) => (path.startsWith('/api/search') ? Response.json([hit]) : undefined)
  const search = async () => (await client.snapshot().search('risotto', '')).hits.map(({ id }) => id)
  client.snapshot().edit('A.md', 'risoto')
  expect(await search()).toEqual(['B.md', 'A.md'])
  client.snapshot().edit('A.md', 'risotto')
  expect(await search()).toEqual(['A.md', 'B.md'])
})

it('dates a note by what is typed, without new entries for every save', async () => {
  const server = new FakeServer(session('dates'), { 'A.md': 'one', 'B.md': 'two' })
  const client = await writing(server, 'A.md')
  const date = () => client.snapshot().entries.find((e) => e.id === 'A.md')!.editedAt!
  expect(date()).toBe(server.now)
  server.intercept = () => Promise.reject(new TypeError('Connection lost'))
  client.snapshot().edit('A.md', 'one more')
  await client.snapshot().flush()
  expect(Date.now() - Date.parse(date())).toBeLessThan(10_000)
  const { entries } = client.snapshot()
  client.snapshot().edit('A.md', 'one more word')
  await client.snapshot().flush()
  expect(client.snapshot().entries).toBe(entries)
})

describe('changing a note that is not open', () => {
  const notes = { 'A.md': 'a', 'B.md': 'one\ntwo\nthree' }
  const swap = (from: string, to: string) => (text: string) => text.replace(from, to)

  it('builds on changes that are not sent yet', async () => {
    const server = new FakeServer(session('edit-note'), notes)
    const client = await writing(server, 'A.md')
    server.intercept = () => Promise.reject(new TypeError('Connection lost'))
    const { editNote, read } = client.snapshot()
    expect(await editNote('B.md', swap('one', '1'))).toEqual({
      before: notes['B.md'],
      after: '1\ntwo\nthree',
    })
    await Promise.all([editNote('B.md', swap('two', '2')), editNote('B.md', swap('three', '3'))])
    expect((await read('B.md')).text).toBe('1\n2\n3')
    server.intercept = () => undefined
    await client.snapshot().sync()
    expect(server.files.get('B.md')!.text).toBe('1\n2\n3')
    // One edit has all of it, which the server merges with what others made of the note.
    expect(server.stored).toMatchObject([{ baseRevision: 1, baseText: notes['B.md'] }])
  })

  it('takes the place of typing if the note is open by now', async () => {
    const server = new FakeServer(session('edit-open'), notes)
    const client = await writing(server, 'B.md')
    client.snapshot().edit('B.md', 'one\ntwo\nthree\nfour')
    await client.snapshot().editNote('B.md', swap('one', '1'))
    expect(client.snapshot().doc!.text).toBe('1\ntwo\nthree\nfour')
    await client.snapshot().sync()
    expect(server.files.get('B.md')!.text).toBe('1\ntwo\nthree\nfour')
  })

  it('leaves the note as it is when nothing changes', async () => {
    const server = new FakeServer(session('edit-nothing'), notes)
    const client = await writing(server, 'A.md')
    const refuse = () => {
      throw new Error('No')
    }
    await expect(client.snapshot().editNote('B.md', refuse)).rejects.toThrow('No')
    await client.snapshot().editNote('B.md', (text) => text)
    expect(client.snapshot().pending).toBe(0)
    await client.snapshot().trash('B.md')
    await expect(client.snapshot().editNote('B.md', swap('one', '1'))).rejects.toThrow('in the trash')
  })
})

it('tells the server which changes the assistant wrote', async () => {
  const server = new FakeServer(session('assisted'), { 'A.md': 'one', 'B.md': 'two' })
  const client = await writing(server, 'A.md')
  const { edit, flush, sync, create } = client.snapshot()
  const last = async () => {
    await flush()
    await sync()
    return server.stored.at(-1)
  }
  edit('A.md', 'one!')
  expect((await last())!.assisted).toBeUndefined()
  // One save with words of both counts as the assistant's.
  edit('A.md', 'one! two', true)
  edit('A.md', 'one! two!')
  expect(await last()).toMatchObject({ kind: 'edit', text: 'one! two!', assisted: true })
  // Unsent edits of both stay apart.
  edit('A.md', 'one! two! three', true)
  await flush()
  edit('A.md', 'one')
  expect((await last())!.assisted).toBeUndefined()
  expect(server.stored.at(-2)).toMatchObject({ text: 'one! two! three', assisted: true })
  await client.snapshot().editOther(server.files.get('B.md')!, 'two!')
  expect(await last()).toMatchObject({ entityId: 'B.md', assisted: true })
  await client.snapshot().editNote('B.md', (text) => text + '!', true)
  expect(await last()).toMatchObject({ text: 'two!!', assisted: true })
  await client.snapshot().editNote('A.md', (text) => text + '!', true)
  expect(await last()).toMatchObject({ text: 'one!', assisted: true })
  await client.snapshot().editNote('A.md', (text) => text + '!')
  expect((await last())!.assisted).toBeUndefined()
  await create('C.md', 'note', 'three', true)
  expect(await last()).toMatchObject({ path: 'C.md', assisted: true })
  await create('D.md', 'note', 'four')
  expect((await last())!.assisted).toBeUndefined()
})

describe('while the server is away', () => {
  let server: FakeServer, client: Client
  const down = () => Response.json({ error: 'Bad gateway' }, { status: 502 })

  beforeEach(async () => {
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('EventSource', FakeEvents)
    FakeEvents.opened = []
    server = new FakeServer(session('away', false), { 'A.md': 'one' })
    client = open(server.session)
    await status(client, 'Synced')
    vi.useFakeTimers()
  })

  it('finds the server again after a single search could not reach it', async () => {
    let failed = 0
    server.intercept = (path) => (path.startsWith('/api/search') && !failed++ ? down() : undefined)
    await client.snapshot().search('one', '')
    expect(failed).toBe(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(client.snapshot().status).toBe('Synced')
  })

  it('listens to the server again after it refused the connection', async () => {
    server.intercept = down
    FakeEvents.opened[0].fail(true)
    await vi.advanceTimersByTimeAsync(200)
    expect(client.snapshot().status).toBe('Offline')
    server.intercept = () => undefined
    await vi.advanceTimersByTimeAsync(5000)
    expect(client.snapshot().status).toBe('Synced')
    expect(FakeEvents.opened).toHaveLength(2)
    server.write('A.md', 'two')
    FakeEvents.opened[1].message()
    await vi.advanceTimersByTimeAsync(200)
    expect(client.snapshot().entries[0].revision).toBe(2)
  })

  it('hears of scheduled tasks, and may have missed some while it was away', async () => {
    const heard = vi.fn()
    const stop = client.snapshot().watch('tasks', heard)
    FakeEvents.opened[0].send('tasks', {})
    expect(heard).toHaveBeenCalledTimes(1)
    FakeEvents.opened[0].send('open', {})
    expect(heard).toHaveBeenCalledTimes(2)
    FakeEvents.opened[0].send('chats', {})
    expect(heard).toHaveBeenCalledTimes(2)
    stop()
    FakeEvents.opened[0].send('tasks', {})
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('hears when AI settings are saved, but not on routine syncs', async () => {
    const heard = vi.fn()
    const stop = client.snapshot().watch('ai', heard)
    await client.snapshot().sync()
    expect(heard).not.toHaveBeenCalled()
    client.snapshot().setAI({ ...client.snapshot().ai, model: 'next' })
    expect(heard).toHaveBeenCalledTimes(1)
    stop()
    client.snapshot().setAI({ ...client.snapshot().ai, model: 'later' })
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('hears of the size of a block', async () => {
    const place = { kind: 'embed', from: 0, to: 10 }
    server.resize({ entry: 'A.md', id: 'a', place, size: { width: 300, height: 0 } })
    FakeEvents.opened[0].send('sizes', {})
    await vi.advanceTimersByTimeAsync(200)
    expect(readSizes('A.md')).toMatchObject([{ id: 'a', width: 300 }])
  })

  it('hears of what was collapsed', async () => {
    server.fold({ entry: 'A.md', section: 'one', turned: true })
    FakeEvents.opened[0].send('folds', {})
    await vi.advanceTimersByTimeAsync(200)
    expect([...readFolds('A.md')]).toEqual(['one'])
  })

  it('hears of what the owner did in the app on another device', async () => {
    server.leave({ name: 'sidebar', value: '"chats"' })
    server.requests.length = 0
    FakeEvents.opened[0].send('state', {})
    await vi.advanceTimersByTimeAsync(10)
    expect(readState('sidebar')).toBe('chats')
    expect(server.requests).toHaveLength(1)
  })

  it('waits longer and longer, however often the browser tries to listen', async () => {
    server.intercept = down
    server.requests.length = 0
    for (let second = 0; second < 60; second += 3) {
      FakeEvents.opened[0].fail()
      await vi.advanceTimersByTimeAsync(3000)
    }
    expect(server.requests.length).toBeLessThanOrEqual(8)
  })

  it('syncs at once when the server is heard again', async () => {
    server.intercept = down
    FakeEvents.opened[0].fail()
    await vi.advanceTimersByTimeAsync(40_000)
    server.intercept = () => undefined
    FakeEvents.opened[0].message()
    await vi.advanceTimersByTimeAsync(200)
    expect(client.snapshot().status).toBe('Synced')
  })

  it('leaves no attempt behind when it stops', async () => {
    await client.snapshot().open('A.md')
    server.intercept = () => {
      // An edit while the attempt runs plans another one.
      client.snapshot().edit('A.md', 'typed')
      return down()
    }
    await expect(client.snapshot().sync()).rejects.toThrow('Bad gateway')
    client.stop()
    server.requests.length = 0
    await vi.advanceTimersByTimeAsync(120_000)
    expect(server.requests).toEqual([])
  })

  // A browser has only six connections to a server. One that nobody closes takes a place for good.
  it('leaves no connection behind when it stops during an attempt', async () => {
    const [stream] = FakeEvents.opened
    stream.fail(true)
    const looks = deferred<Response>()
    server.intercept = (path) => (path.startsWith('/api/state') ? looks.promise : undefined)
    stream.send('open', {})
    server.requests.length = 0
    const attempt = client.snapshot().sync()
    await vi.waitFor(() => expect(server.requests.join()).toContain('/api/state'))
    client.stop()
    looks.resolve(down())
    await attempt.catch(() => {})
    expect(FakeEvents.opened.filter(({ readyState }) => readyState !== FakeEvents.CLOSED)).toEqual([])
  })
})

// Nobody tells a tab without an offline copy what another one saw in the meantime.
it('finds what changed right before it began to listen to the connection of another tab', async () => {
  vi.stubGlobal('navigator', { onLine: true, locks: navigator.locks })
  vi.stubGlobal('EventSource', FakeEvents)
  FakeEvents.opened = []
  const server = new FakeServer(session('joining', false), { 'A.md': 'one' })
  const first = open(server.session)
  await status(first, 'Synced')
  await vi.waitFor(() => expect(FakeEvents.opened).toHaveLength(1))
  const [events] = FakeEvents.opened
  let changed = false
  const second = open(server.session)
  server.intercept = (path) => {
    // It has compared its notes by now, and doesn't listen yet.
    if (path.startsWith('/api/state') && !changed) {
      changed = true
      server.write('A.md', 'two')
      events.message()
    }
    return undefined
  }
  for (const client of [first, second])
    await vi.waitFor(() => expect(client.snapshot().entries[0]?.revision).toBe(2), { timeout: 3000 })
  expect(changed).toBe(true)
})

it('is online again as soon as another tab has something from the server', async () => {
  const server = new FakeServer(session('two tabs'), { 'A.md': 'one' })
  const first = open(server.session)
  await status(first, 'Synced')
  let away = true
  server.intercept = () => (away ? Response.json({ error: 'Bad gateway' }, { status: 502 }) : undefined)
  const second = open(server.session)
  // Each time that it fails, it waits longer before it asks again.
  for (let tries = 0; tries < 6; tries++)
    await second
      .snapshot()
      .sync()
      .catch(() => {})
  expect(second.snapshot().status).toBe('Offline')

  away = false
  server.write('A.md', 'two')
  await first.snapshot().sync()
  await status(second, 'Synced')
  expect(second.snapshot().entries[0].revision).toBe(2)
})

it('answers an agent that asks for a canvas while the page can draw one', async () => {
  vi.stubGlobal('EventSource', FakeEvents)
  FakeEvents.opened = []
  const server = new FakeServer(session('agent'), { 'A.md': 'one' })
  const answers: [string, unknown][] = []
  server.intercept = (path, init) => {
    if (!path.startsWith('/api/canvas/')) return
    answers.push([path, JSON.parse(init.body as string)])
    return Response.json({ ok: true })
  }
  const client = open(server.session)
  await status(client, 'Synced')
  const [events] = FakeEvents.opened
  const look = vi.fn(async (_vault: () => unknown, call: { id: string }) => {
    if (call.id === 'bad') throw new Error('No such shape.')
    return { shapes: [] }
  })
  const leave = client.snapshot().lookWith(look)
  events.send('canvas', { id: 'one', saved: true })
  events.send('canvas', { id: 'bad', saved: true })
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  expect(answers).toContainEqual(['/api/canvas/one', { shapes: [] }])
  expect(answers).toContainEqual(['/api/canvas/bad', { error: 'No such shape.' }])

  leave()
  events.send('canvas', { id: 'late', saved: true })
  await client.snapshot().sync()
  expect(look).toHaveBeenCalledTimes(2)
  expect(answers).toHaveLength(2)
})

it('sends an edit while a large file still downloads', async () => {
  const server = new FakeServer(session('large-file'), { 'A.md': 'one' })
  server.attach('film.mp4')
  const download = deferred<undefined>()
  server.intercept = (path) => (path.startsWith('/api/assets/') ? download.promise : undefined)
  const client = open(server.session)
  await vi.waitFor(() => expect(server.requests).toContain('/api/assets/film.mp4'))
  await client.snapshot().open('A.md')
  client.snapshot().edit('A.md', 'one more')
  await client.snapshot().sync()
  expect(server.files.get('A.md')?.text).toBe('one more')
  expect(client.snapshot().status).toBe('Syncing')
  download.resolve(undefined)
  await status(client, 'Synced')
})

it('asks for a missing file at once when the owner syncs', async () => {
  const server = new FakeServer(session('missing-file'))
  server.attach('photo.png')
  server.intercept = (path) =>
    path === '/api/assets/photo.png' ? Response.json({ error: 'Unreadable' }, { status: 500 }) : undefined
  // By itself, the device waits 1.25 seconds.
  vi.spyOn(Math, 'random').mockReturnValue(1)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const client = open(server.session)
  await status(client, 'Sync failed')
  server.intercept = () => undefined
  await client.snapshot().sync()
  await vi.waitFor(() => expect(client.snapshot().status).toBe('Synced'), { interval: 5, timeout: 500 })
})

// The server needs it to know which file a link or a folder means.
it('says with a change what the device had seen of the files', async () => {
  const server = new FakeServer(session('seen'), { 'Plan.md': 'one' })
  const client = open(server.session)
  await status(client, 'Synced')
  let away = true
  server.intercept = () => {
    if (away) throw new TypeError('Connection lost')
    return undefined
  }
  server.write('Budget.md', 'one', 'Plan.md')
  await client.snapshot().create('New.md', 'note', '[[Plan]]')
  await client.snapshot().upload(new File(['bytes'], 'a.png'), '')
  away = false
  await client.snapshot().sync()
  await client.snapshot().create('Later.md', 'note', '[[Budget]]')
  await client.snapshot().sync()
  expect(server.stored.map(({ path, seen }) => [path, seen])).toEqual([
    ['New.md', 1],
    ['a.png', 1],
    ['Later.md', server.cursor - 1],
  ])
})

it('shows how far an interrupted sync got', async () => {
  const server = new FakeServer(session('interrupted'))
  const client = open(server.session)
  await status(client, 'Synced')
  server.intercept = () => {
    throw new TypeError('Connection lost')
  }
  const { upload } = client.snapshot()
  for (const name of ['a.png', 'b.png']) await upload(new File(['bytes'], name), '')
  let uploads = 0
  server.intercept = (path) => {
    if (path === '/api/assets' && ++uploads === 2) throw new TypeError('Connection lost')
    return undefined
  }
  await expect(client.snapshot().sync()).rejects.toThrow('cannot be reached')
  expect(client.snapshot().status).toBe('Offline · 1 pending')
  expect(client.snapshot().entries.map((entry) => entry.revision)).toEqual([1, 0])
})

it('puts new files into the folder that is there, whatever form its accents have', async () => {
  const [one, two] = ['\u00dcbung', 'U\u0308bung']
  const client = open(new FakeServer(session('forms')).session)
  await status(client, 'Synced')
  const { create, upload } = client.snapshot()
  await create(two, 'folder')
  expect((await create(one + '/A.md', 'note')).path).toBe(two + '/A.md')
  const file = (name: string) => new File(['bytes'], name)
  const first = await upload(file(two + '.png'), one)
  expect(first.path).toBe(`${two}/${two}.png`)
  // The same file once more, and another one with its name.
  expect((await upload(file(one + '.png'), one)).id).toBe(first.id)
  expect((await upload(new File(['others'], one + '.png'), one)).path).toBe(`${two}/${one} (2).png`)
  await expect(create(one, 'folder')).rejects.toThrow('already taken')
  expect(client.snapshot().entries.filter(({ kind }) => kind === 'folder')).toHaveLength(1)
})

it('removes everything from the device once it is all on the server', async () => {
  const kept = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  })
  const server = new FakeServer(session('sign-out'), { 'A.md': 'one' })
  const client = await writing(server, 'A.md')
  store(newChatKey(server.session), 'draft')
  client.snapshot().edit('A.md', 'one more')
  await client.snapshot().signOut()
  expect(readStored(newChatKey(server.session))).toBeNull()
  expect(server.files.get('A.md')?.text).toBe('one more')
  expect(server.ended).toBe(true)
  const repo = new Repository()
  await repo.start(server.session)
  expect(await repo.allDocuments()).toEqual([])
})

it('stays signed in while the server does not take a change', async () => {
  const server = new FakeServer(session('sign-out-blocked'), { 'A.md': 'one' })
  const client = await writing(server, 'A.md')
  server.purge('A.md')
  client.snapshot().edit('A.md', 'one more')
  await expect(client.snapshot().signOut()).rejects.toThrow('could not sync')
  expect(server.ended).toBe(false)
  expect(client.snapshot().status).toBe('Needs recovery')
})

it.each(['move', 'trash'] as const)('gives up a %s of a note that is gone for good', async (kind) => {
  const server = new FakeServer(session(`gone-${kind}`), { 'A.md': 'one', 'B.md': 'two' })
  const client = await writing(server, 'B.md')
  server.purge('A.md')
  if (kind === 'move') await client.snapshot().move('A.md', 'New.md')
  else await client.snapshot().trash('A.md')
  client.snapshot().edit('B.md', 'two more')
  await client.snapshot().sync()
  expect(client.snapshot()).toMatchObject({ pending: 0, status: 'Synced', error: '' })
  expect(client.snapshot().entries.map(({ path }) => path)).toEqual(['B.md'])
  expect(server.files.get('B.md')?.text).toBe('two more')
  await client.snapshot().signOut()
  expect(server.ended).toBe(true)
})

it('keeps the last copy of a note that was restored here and is gone for good', async () => {
  const server = new FakeServer(session('gone-restore'), { 'A.md': 'one', 'B.md': 'two' })
  const client = await writing(server, 'A.md')
  await client.snapshot().trash('A.md')
  await client.snapshot().sync()
  await client.snapshot().open('B.md')
  server.purge('A.md')
  await client.snapshot().restore('A.md')
  await client.snapshot().sync()
  expect(client.snapshot()).toMatchObject({ pending: 1, status: 'Needs recovery' })
  expect((await client.snapshot().read('A.md')).text).toBe('one')
})

it.each([true, false])(
  'saves edits as a new note when the old one was also moved here and is gone for good (trusted: %s)',
  async (trusted) => {
    const server = new FakeServer(session(`moved-gone-${trusted}`, trusted), { 'A.md': 'one' })
    const client = await writing(server, 'A.md')
    server.purge('A.md')
    client.snapshot().edit('A.md', 'one more')
    await client.snapshot().move('A.md', 'New.md')
    client.snapshot().edit('A.md', 'one more word')
    await client.snapshot().sync()
    expect(client.snapshot()).toMatchObject({ pending: 3, status: 'Needs recovery' })
    const saved = await client.snapshot().recovery?.save()
    expect(saved?.path).toBe('A (recovered).md')
    await client.snapshot().sync()
    expect(client.snapshot()).toMatchObject({ pending: 0, status: 'Synced' })
    expect([...server.files.values()].map(({ path, text }) => [path, text])).toEqual([
      ['A (recovered).md', 'one more word'],
    ])
  },
)

it('tells whether a note opened, or the owner went on to another', async () => {
  const server = new FakeServer(session('switching', false), { 'A.md': 'one', 'B.md': 'two' })
  const client = open(server.session)
  await status(client, 'Synced')
  const first = client.snapshot().open('A.md')
  const second = client.snapshot().open('B.md')
  expect(await Promise.all([first, second])).toEqual([false, true])
  expect(client.snapshot().doc?.text).toBe('two')
})

it('opens the version that arrives while a note is opening', async () => {
  const server = new FakeServer(session('opening', false), { 'A.md': 'one' })
  const client = open(server.session)
  await status(client, 'Synced')
  const answer = deferred<undefined>()
  server.intercept = (path) => (path.startsWith('/api/changes') ? answer.promise : undefined)
  const asked = server.requests.length
  const syncing = client.snapshot().sync()
  await vi.waitFor(() => expect(server.requests.slice(asked)).toContain('/api/changes?after=1'))

  // The sync gets its answer just after the open note was read.
  const cache = vi.spyOn(Repository.prototype, 'cache')
  cache.mockImplementationOnce(async function (this: Repository, doc) {
    await this.cache(doc)
    server.write('A.md', 'two')
    answer.resolve(undefined)
    await vi.waitFor(async () => expect((await this.document('A.md'))?.text).toBe('two'))
  })
  await client.snapshot().open('A.md')
  await syncing
  expect(client.snapshot().doc?.text).toBe('two')
})

it('leaves out text for a note that is no longer open', async () => {
  const server = new FakeServer(session('late-edit', false), { 'A.md': 'one', 'B.md': 'two' })
  const client = await writing(server, 'B.md')
  client.snapshot().edit('A.md', 'typed in A')
  expect(client.snapshot().doc?.text).toBe('two')
  client.snapshot().edit('B.md', 'typed in B')
  expect(client.snapshot().doc?.text).toBe('typed in B')
})

it('keeps the last words when the page breaks', async () => {
  const server = new FakeServer(session('broken-page'), { 'A.md': 'one' })
  const client = await writing(server, 'A.md')
  client.snapshot().edit('A.md', 'one more')
  client.stop()
  const next = await writing(server, 'A.md')
  expect(next.snapshot().doc?.text).toBe('one more')
})

it('keeps a comment at its passage while an edit and its new place are stored', async () => {
  const server = new FakeServer(session('comment'), { 'A.md': 'hello world' })
  const client = await writing(server, 'A.md')
  const place = { from: 0, to: 5, quote: 'hello' }
  const thread: Thread = {
    ...place,
    id: 't',
    documentId: 'A.md',
    baseRevision: 1,
    visible: 'hello',
    prefix: '',
    suffix: ' world',
    status: 'open',
    messages: [{ id: 'm', author: 'user', text: 'Shorter', at: '2026-01-02T09:00:00Z' }],
    updatedAt: '2026-01-02T09:00:00Z',
  }
  await client.snapshot().thread(thread)
  const shown = () => client.snapshot().doc!.threads
  client.snapshot().edit('A.md', 'hi world')
  expect(shown()).toMatchObject([{ status: 'detached' }])
  const moved = client.snapshot().thread({ ...thread, to: 2, quote: 'hi' })
  // Nothing was stored yet.
  expect(shown()).toMatchObject([{ status: 'open', from: 0, to: 2, quote: 'hi' }])
  await moved
})

it('offers the same actions all the time', async () => {
  const server = new FakeServer(session('actions', false), { 'A.md': 'one' })
  const client = await writing(server, 'A.md')
  const { actions, ...before } = client.snapshot()
  client.snapshot().edit('A.md', 'one more')
  const after = client.snapshot()
  expect(after.doc).not.toBe(before.doc)
  expect(after.actions).toBe(actions)
  expect(after).toMatchObject(actions)
})

it('shows what is on the device before the server answers', async () => {
  const server = new FakeServer(session('restart'), { 'A.md': 'one' })
  const before = open(server.session)
  await status(before, 'Synced')
  before.stop()
  server.intercept = () => new Promise(() => {})
  const client = open(server.session)
  await vi.waitFor(() => expect(client.snapshot().entries.map((entry) => entry.path)).toEqual(['A.md']))
  expect(client.snapshot().loading).toBe(false)
})

it('saves again after the browser could not open its storage once', async () => {
  const server = new FakeServer(session('unopened'), { 'A.md': 'one' })
  vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
    throw new DOMException('Connection to the database was lost.', 'UnknownError')
  })
  const client = open(server.session)
  await status(client, 'Not saved')
  await client.snapshot().sync()
  await status(client, 'Synced')
  await client.snapshot().open('A.md')
  client.snapshot().edit('A.md', 'one more')
  await client.snapshot().flush()
  const { pending } = await new Repository().start(server.session)
  expect(pending.map((op) => op.text)).toEqual(['one more'])
})

it('saves the open note before another one opens', async () => {
  const server = new FakeServer(session('leaving'), { 'A.md': 'one', 'B.md': 'two' })
  const client = await writing(server, 'A.md')
  client.snapshot().edit('A.md', 'one more')
  await client.snapshot().open('B.md')
  const repo = new Repository()
  const { pending } = await repo.start(server.session)
  expect(pending.map((op) => [op.entityId, op.text])).toEqual([['A.md', 'one more']])
})

// The field came after the client, and Chrome tells the first one first.
it.each(['beforeunload', 'pagehide'])(
  'saves an open field of the note when the page ends (%s)',
  async (type) => {
    const server = new FakeServer(session('leaving'), { 'A.md': 'one' })
    const client = await writing(server, 'A.md')
    const append = vi.spyOn(Repository.prototype, 'append')
    const field = new AbortController()
    onLeave(() => client.snapshot().edit('A.md', 'one cell'), field.signal)
    const event = new Event(type, { cancelable: true })
    window.dispatchEvent(event)
    field.abort()
    expect(event.defaultPrevented).toBe(type === 'beforeunload')
    // At once: the page is gone before a timer ends.
    await vi.waitFor(() => expect(append).toHaveBeenCalled(), { interval: 1, timeout: 100 })
    await client.snapshot().flush()
    const { pending } = await new Repository().start(server.session)
    expect(pending.map((op) => op.text)).toEqual(['one cell'])
  },
)

describe('the copy of what was typed last', () => {
  const hide = (hidden: boolean) => {
    Object.assign(document, { hidden })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  const copies = () => storedKeys('folio:').filter((key) => key.includes(':typed:'))
  beforeEach(() => {
    const methods = {
      getItem(this: Record<string, string>, key: string) {
        return this[key] ?? null
      },
      setItem(this: Record<string, string>, key: string, value: string) {
        this[key] = value
      },
      removeItem(this: Record<string, string>, key: string) {
        delete this[key]
      },
    }
    vi.stubGlobal('localStorage', Object.create(methods))
  })
  /** The browser ends the page before IndexedDB has stored anything. */
  async function killed(server: FakeServer, id: string, type: (client: Client) => void) {
    const client = await writing(server, id)
    const append = vi.spyOn(Repository.prototype, 'append').mockReturnValue(new Promise(() => {}))
    type(client)
    hide(true)
    await vi.waitFor(() => expect(append).toHaveBeenCalled())
    append.mockRestore()
    client.stop()
    hide(false)
  }

  it('comes back when a phone ended the page before the storage had it', async () => {
    const server = new FakeServer(session('killed'), { 'A.md': 'one' })
    await killed(server, 'A.md', (client) => client.snapshot().edit('A.md', 'one more'))
    expect(copies()).toHaveLength(1)
    const next = open(server.session)
    await vi.waitFor(() => expect(server.files.get('A.md')?.text).toBe('one more'))
    await status(next, 'Synced')
    expect(copies()).toEqual([])
  })

  it('merges with what another device did since', async () => {
    const server = new FakeServer(session('killed-late'), { 'A.md': 'one' })
    await killed(server, 'A.md', (client) => client.snapshot().edit('A.md', 'one more'))
    server.write('A.md', 'other')
    const next = open(server.session)
    await status(next, 'Synced')
    expect(server.stored.at(-1)).toMatchObject({ baseRevision: 1, baseText: 'one', text: 'one more' })
  })

  it('is not stored twice when the page ended right after it was stored', async () => {
    const server = new FakeServer(session('killed-after'), { 'A.md': 'one' })
    const client = await writing(server, 'A.md')
    client.snapshot().edit('A.md', 'one more')
    hide(true)
    const [copy] = copies()
    const kept = readStored(copy)
    expect(kept).toContain('one more')
    await client.snapshot().sync()
    expect(copies()).toEqual([])
    client.stop()
    store(copy, kept)
    const sent = server.stored.length
    const next = open(server.session)
    await status(next, 'Synced')
    expect(server.stored).toHaveLength(sent)
    expect(copies()).toEqual([])
  })

  it('has the text of a field that stays open, until somebody looks at it again', async () => {
    const server = new FakeServer(session('killed-field'), { 'A.md': 'one' })
    const client = await writing(server, 'A.md')
    const field = new AbortController()
    onLeave(
      () => {},
      field.signal,
      () => 'one more, and a footnote',
    )
    client.snapshot().edit('A.md', 'one more')
    hide(true)
    await client.snapshot().sync()
    expect(server.files.get('A.md')?.text).toBe('one more')
    // The tab is still there, so the text is not for another one.
    const other = open(server.session)
    await status(other, 'Synced')
    expect(copies()).toHaveLength(1)
    other.stop()
    hide(false)
    expect(copies()).toEqual([])

    hide(true)
    await client.snapshot().flush()
    client.stop()
    field.abort()
    await status(open(server.session), 'Synced')
    expect(server.files.get('A.md')?.text).toBe('one more, and a footnote')
  })

  it('has the changes of an open file', async () => {
    const server = new FakeServer(session('killed-file'))
    server.attach('Plan.csv', 'a,b')
    const client = open(server.session)
    await status(client, 'Synced')
    const append = vi.spyOn(Repository.prototype, 'append').mockReturnValue(new Promise(() => {}))
    const file = await client.snapshot().openAsset('Plan.csv', { read: () => 'a,c', show: () => {} })
    file.changed()
    hide(true)
    await vi.waitFor(() => expect(append).toHaveBeenCalled())
    append.mockRestore()
    client.stop()
    const next = open(server.session)
    await vi.waitFor(async () => expect(await next.snapshot().readAsset('Plan.csv')).toBe('a,c'))
    await status(next, 'Synced')
    expect(server.stored.at(-1)).toMatchObject({ kind: 'asset', entityId: 'Plan.csv', baseRevision: 1 })
  })

  it('is stored once when the last page still stores it while the next one starts', async () => {
    const server = new FakeServer(session('killed-slowly'))
    server.attach('Plan.csv', 'a,b')
    const client = open(server.session)
    await status(client, 'Synced')
    const file = await client.snapshot().openAsset('Plan.csv', { read: () => 'a,c', show: () => {} })
    // Neither page can see that the other one is about to store it.
    const both = deferred<void>()
    let waiting = 0
    async function together(this: Repository, ...change: Parameters<Repository['append']>) {
      if (++waiting === 2) both.resolve()
      await both.promise
      return this.append(...change)
    }
    vi.spyOn(Repository.prototype, 'append').mockImplementationOnce(together).mockImplementationOnce(together)
    file.changed()
    hide(true)
    client.stop()
    const next = open(server.session)
    await status(next, 'Synced')
    expect(waiting).toBe(2)
    expect(server.stored).toMatchObject([{ kind: 'asset', entityId: 'Plan.csv', baseRevision: 1 }])
    expect(server.files.get('Plan.csv')?.text).toBe('a,c')
    expect(copies()).toEqual([])
  })

  it('is not made for someone who does not stay signed in', async () => {
    const server = new FakeServer(session('killed-shared', false), { 'A.md': 'one' })
    await killed(server, 'A.md', (client) => client.snapshot().edit('A.md', 'one more'))
    expect(copies()).toEqual([])
  })
})

it('goes on from the saved text when typing continues during a save', async () => {
  const server = new FakeServer(session('typing'), { 'A.md': 'one' })
  const client = await writing(server, 'A.md')
  const append = vi.spyOn(Repository.prototype, 'append')
  append.mockImplementationOnce(function (this: Repository, draft) {
    client.snapshot().edit('A.md', 'one two')
    return this.append(draft)
  })
  client.snapshot().edit('A.md', 'one t')
  await client.snapshot().flush()
  expect(client.snapshot().doc?.text).toBe('one two')
  await client.snapshot().sync()
  expect(server.files.get('A.md')?.text).toBe('one two')
  expect(server.stored.map((op) => op.text)).toEqual(['one two'])
})

it('sends what was written offline as one edit, and never changes one that the server may have', async () => {
  const server = new FakeServer(session('writing'), { 'A.md': 'one' })
  const client = await writing(server, 'A.md')
  const type = async (text: string) => {
    client.snapshot().edit('A.md', text)
    await client.snapshot().flush()
  }
  await type('one t')
  await type('one tw')
  await type('one two')
  expect(client.snapshot().pending).toBe(1)

  // The server takes it, but the answer never arrives.
  let lost = true
  server.intercept = (path, init) => {
    if (path !== '/api/sync' || !lost) return undefined
    lost = false
    const { operations } = JSON.parse(init.body as string) as { operations: Operation[] }
    server.receive(operations)
    throw new TypeError('Connection lost')
  }
  await expect(client.snapshot().sync()).rejects.toThrow('cannot be reached')
  await type('one two t')
  await type('one two three')
  expect(client.snapshot().pending).toBe(2)
  await client.snapshot().sync()
  expect(server.stored.map((op) => op.text)).toEqual(['one two', 'one two three'])
  expect(server.stored[0]).toMatchObject({ baseRevision: 1, baseText: 'one' })
  expect(server.stored[1].parentOpId).toBe(server.stored[0].opId)
  expect(client.snapshot().pending).toBe(0)
})

it('shows in one tab what another one changes', async () => {
  const server = new FakeServer(session('tabs'), { 'A.md': 'one' })
  const first = await writing(server, 'A.md')
  const second = await writing(server, 'A.md')
  first.snapshot().edit('A.md', 'one more')
  await first.snapshot().flush()
  await vi.waitFor(() => expect(second.snapshot().doc?.text).toBe('one more'))
  expect(second.snapshot().pending).toBe(1)
})

it('shows the same entries after a sync that brought nothing new', async () => {
  const server = new FakeServer(session('same-entries'), { 'A.md': 'one', 'B.md': 'two' })
  const client = await writing(server, 'A.md')
  const { entries } = client.snapshot()
  client.snapshot().edit('A.md', 'one more')
  await client.snapshot().sync()
  const [a, b] = client.snapshot().entries
  expect(a.revision).toBe(2)
  expect(b).toBe(entries[1])
  const now = client.snapshot().entries
  await client.snapshot().sync()
  expect(client.snapshot().entries).toBe(now)
})

it('asks for news at once, and sends a change only to the vault it knows', async () => {
  const server = new FakeServer(session('together'), { 'A.md': 'one' })
  const client = await writing(server, 'A.md')
  const answers = [deferred<undefined>(), deferred<undefined>()]
  let waiting = answers[0]
  server.intercept = (path) => (path === '/api/session' ? waiting.promise : undefined)

  server.write('B.md', 'two')
  server.requests.length = 0
  const news = client.snapshot().sync()
  await vi.waitFor(() => expect(server.requests).toContain('/api/changes?after=1'))
  // They count only once the server is known to have the same vault.
  expect(client.snapshot().entries).toHaveLength(1)
  answers[0].resolve(undefined)
  await news
  expect(client.snapshot().entries).toHaveLength(2)

  waiting = answers[1]
  client.snapshot().edit('A.md', 'one more')
  server.requests.length = 0
  const sent = client.snapshot().sync()
  await vi.waitFor(() => expect(server.requests).toEqual(['/api/session']))
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(server.requests).toEqual(['/api/session'])
  answers[1].resolve(undefined)
  await sent
  expect(server.stored).toHaveLength(1)
})

describe('without room for the offline copy', () => {
  const room = { quota: 0, usage: 0 }
  beforeEach(() => {
    room.quota = 0
    const storage = { estimate: async () => room }
    vi.stubGlobal('navigator', { onLine: true, locks: navigator.locks, storage })
  })

  it('says so until there is room again', async () => {
    const server = new FakeServer(session('room'), { 'A.md': 'one' })
    const client = open(server.session)
    await status(client, 'Storage full')
    room.quota = 1_000_000
    await client.snapshot().sync()
    await status(client, 'Synced')
    expect(client.snapshot()).toMatchObject({ error: '', incomplete: false })
  })

  it('says the same all the time while the owner writes and everything syncs', async () => {
    const server = new FakeServer(session('no room'), { 'A.md': 'one' })
    server.attach('photo.png')
    const client = open(server.session)
    await status(client, 'Storage full')
    await client.snapshot().open('A.md')
    const said = new Set<string>()
    client.subscribe(() => {
      const { status, error, incomplete } = client.snapshot()
      said.add([status, error, incomplete].join(' | '))
    })
    for (const text of ['one two', 'one two three']) {
      client.snapshot().edit('A.md', text)
      await client.snapshot().sync()
    }
    expect(server.files.get('A.md')!.text).toBe('one two three')
    expect([...said]).toEqual(['Storage full | Not enough space for the offline vault. | true'])
  })

  it('sends a change again after a sync that failed', async () => {
    const server = new FakeServer(session('no room, again'), { 'A.md': 'one' })
    const client = open(server.session)
    await status(client, 'Storage full')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    server.intercept = () => Response.json({ error: 'Busy' }, { status: 500 })
    await client.snapshot().create('B.md', 'note')
    await expect(client.snapshot().sync()).rejects.toThrow('Busy')
    expect(client.snapshot()).toMatchObject({ status: 'Sync failed', error: 'Busy', incomplete: false })
    server.intercept = () => undefined
    await vi.advanceTimersByTimeAsync(1500)
    await vi.waitFor(() => expect(client.snapshot().pending).toBe(0))
  })
})
