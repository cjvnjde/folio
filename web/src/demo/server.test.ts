import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { assetPath, emptyTrash, getHistory } from '../api'
import { Client } from '../sync/client'
import { session } from '../sync/testing'
import { DemoServer, sampleId, type SampleFile } from './server'

const clients: Client[] = []
const editedAt = '2026-01-01T00:00:00Z'

/** The app's own sync with a demo that has these files. */
async function open(texts: Record<string, string>, more: SampleFile[] = []) {
  const server = new DemoServer(session('demo', false))
  await server.fill([...Object.entries(texts).map(([path, text]) => ({ path, text, editedAt })), ...more])
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
    path.startsWith('/api/') ? server.answer(path, init) : Promise.resolve(new Response('from ' + path)),
  )
  const client = new Client(session('demo', false))
  clients.push(client)
  client.start()
  const synced = async () => {
    await client.snapshot().sync()
    await vi.waitFor(() => expect(client.snapshot()).toMatchObject({ status: 'Synced', pending: 0 }))
  }
  await synced()
  const paths = () => server.entries.flatMap(({ path, deleted }) => (deleted ? [] : path)).sort()
  const read = async (path: string) => {
    const { id } = server.entries.find((entry) => entry.path === path && !entry.deleted)!
    return (await client.snapshot().read(id)).text
  }
  return { server, client, synced, paths, read }
}

beforeEach(() => {
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
  vi.stubGlobal('location', { origin: 'http://folio.test', reload: vi.fn() })
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('EventSource', undefined)
})
afterEach(() => {
  for (const client of clients.splice(0)) client.stop()
  vi.unstubAllGlobals()
})

it('shows the sample files with the folders around them', async () => {
  const { client, read } = await open({ 'A.md': 'one', 'Trips/2026/B.md': 'two' })
  const entries = client.snapshot().entries.map(({ path, kind }) => `${kind} ${path}`)
  expect(entries.sort()).toEqual(['folder Trips', 'folder Trips/2026', 'note A.md', 'note Trips/2026/B.md'])
  expect(await read('Trips/2026/B.md')).toBe('two')
})

it('keeps edits and their history', async () => {
  const { client, synced, read } = await open({ 'A.md': 'one' })
  const id = await sampleId('A.md')
  await client.snapshot().open(id)
  client.snapshot().edit(id, 'one two')
  await client.snapshot().flush()
  await synced()
  expect(await read('A.md')).toBe('one two')
  const [newest, oldest] = await getHistory(id, Infinity)
  expect(newest).toMatchObject({ revision: 2, text: 'one two' })
  await client.snapshot().restore(id, oldest)
  await synced()
  expect(await read('A.md')).toBe('one')
  expect((await getHistory(id, Infinity))[0]).toMatchObject({ revision: 3, branchFrom: 1 })
})

it('describes no version as deleted that never was', async () => {
  const { client, synced } = await open({ 'A.md': 'one' })
  const note = await client.snapshot().create('B.md', 'note', 'two')
  await synced()
  await client.snapshot().editNote(note.id, (text) => text + ' three')
  await synced()
  const versions = await getHistory(note.id, Infinity)
  expect(versions).toHaveLength(2)
  // An entry that says false and one that says nothing would look like a change.
  expect(new Set(versions.map(({ deleted }) => deleted)).size).toBe(1)
})

it('corrects links when a note or a folder moves', async () => {
  const { client, synced, paths, read } = await open({
    'A.md': '[[B]] and [b](Trips/B.md)',
    'Trips/B.md': '[a](../A.md)',
  })
  await client.snapshot().move(await sampleId('Trips'), 'Old/Trips')
  await synced()
  expect(paths()).toEqual(['A.md', 'Old', 'Old/Trips', 'Old/Trips/B.md'])
  expect(await read('A.md')).toBe('[[B]] and [b](Old/Trips/B.md)')
  expect(await read('Old/Trips/B.md')).toBe('[a](../../A.md)')
})

it('moves a folder to the trash and back, and clears the trash', async () => {
  const { client, synced, paths } = await open({ 'A.md': 'one', 'Trips/B.md': 'two' })
  const folder = await sampleId('Trips')
  await client.snapshot().trash(folder)
  await synced()
  expect(paths()).toEqual(['A.md'])
  await client.snapshot().restore(folder)
  await synced()
  expect(paths()).toEqual(['A.md', 'Trips', 'Trips/B.md'])
  await client.snapshot().trash(folder)
  await synced()
  await emptyTrash()
  await synced()
  expect(client.snapshot().entries.map(({ path }) => path)).toEqual(['A.md'])
})

it('stores an upload in a folder that it makes', async () => {
  const { client, synced, paths } = await open({ 'A.md': 'one' })
  const file = await client.snapshot().upload(new File(['wave'], 'Wave.txt'), 'assets')
  await synced()
  expect(paths()).toEqual(['A.md', 'assets', 'assets/Wave.txt'])
  expect(await client.snapshot().readAsset(file.id)).toBe('wave')
})

it('keeps the older versions of a file, with the text of a table', async () => {
  const { client, synced } = await open({ 'gear.csv': 'Tripod,1150' })
  const id = await sampleId('gear.csv')
  await client.snapshot().editAsset(id, async (text) => text.replace('1150', '999'))
  await synced()
  expect(await client.snapshot().readAsset(id)).toBe('Tripod,999')
  const versions = await getHistory(id, Infinity)
  expect(versions.map(({ revision, text }) => [revision, text])).toEqual([
    [2, 'Tripod,999'],
    [1, 'Tripod,1150'],
  ])
  const read = async (revision?: number) => (await fetch(assetPath(id, revision))).text()
  expect(await read(1)).toBe('Tripod,1150')
  expect(await read()).toBe('Tripod,999')
  expect((await fetch(assetPath(id, 9))).status).toBe(404)
})

it('loads a sample picture when it is asked for', async () => {
  const { client } = await open({}, [
    { path: 'assets/Lake.svg', url: '/files/lake.svg', hash: 'h', size: 20, editedAt },
  ])
  expect(await client.snapshot().readAsset(await sampleId('assets/Lake.svg'))).toBe('from /files/lake.svg')
})

it('finds words, tags and links', async () => {
  const { client } = await open({ 'A.md': 'A canoe on the lake #trip/water', 'B.md': 'See [[A]]' })
  const { search, tags, tagged, links } = client.snapshot()
  expect((await search('canoe', '')).hits.map(({ path }) => path)).toEqual(['A.md'])
  expect((await tags()).tags.map(({ name }) => name)).toContain('trip/water')
  expect((await tagged('trip/water')).hits.map(({ path }) => path)).toEqual(['A.md'])
  expect((await links(await sampleId('A.md'))).hits.map(({ path }) => path)).toEqual(['B.md'])
})

it('says that it has no server for the rest', async () => {
  const { server } = await open({})
  expect((await server.answer('/api/git')).status).toBe(404)
})

it('keeps the words of the spell check', async () => {
  const server = new DemoServer(session('demo', false), ['Alfama'])
  const change = (body: object) => server.answer('/api/words', { method: 'POST', body: JSON.stringify(body) })
  expect(await (await change({ add: ['Zell', 'Alfama'] })).json()).toEqual({ words: ['Alfama', 'Zell'] })
  await change({ remove: ['Alfama'] })
  expect(await (await server.answer('/api/words')).json()).toEqual({ words: ['Zell'] })
})

it('keeps the sizes of blocks', async () => {
  const { server } = await open({})
  const place = { kind: 'embed', from: 0, to: 10 }
  const change = (body: object) =>
    server.answer('/api/sizes', { method: 'POST', body: JSON.stringify({ changes: [body] }) })
  const after = async (cursor: number) => (await server.answer(`/api/sizes?after=${cursor}`)).json()
  await change({ entry: 'n', id: 'a', place, size: { width: 300, height: 0 } })
  await change({ entry: 'n', id: 'b', place, size: { width: 200, height: 0 } })
  await change({ entry: 'n', id: 'a', place: { ...place, from: 5 } })
  expect(await after(2)).toEqual({
    sizes: [{ entry: 'n', id: 'a', place: { ...place, from: 5 }, size: { width: 300, height: 0 } }],
    cursor: 3,
  })
  await change({ entry: 'n', id: 'b' })
  expect(await after(3)).toEqual({ sizes: [{ entry: 'n', id: 'b' }], cursor: 4 })
})

it('keeps what is collapsed', async () => {
  const { server } = await open({})
  const changes = [{ entry: 'n', section: 'a', turned: true }]
  await server.answer('/api/folds', { method: 'POST', body: JSON.stringify({ changes }) })
  expect(await (await server.answer('/api/folds')).json()).toEqual({ folds: changes, cursor: 1 })
  expect(await (await server.answer('/api/folds?after=1')).json()).toEqual({ folds: [], cursor: 1 })
})

it('keeps uploaded dictionaries', async () => {
  const { server } = await open({})
  const dictionaries = async () => (await server.answer('/api/dictionaries')).json()
  expect(await dictionaries()).toEqual([])
  const files = { rules: 'SET UTF-8', words: '1\nMinze' }
  const body = JSON.stringify({ name: 'German', ...files })
  const added = await (await server.answer('/api/dictionaries', { method: 'POST', body })).json()
  expect(await dictionaries()).toEqual([added])
  expect(await (await server.answer(`/api/dictionaries/${added.id}`)).json()).toEqual(files)
  await server.answer(`/api/dictionaries/${added.id}`, { method: 'DELETE' })
  expect(await dictionaries()).toEqual([])
  expect((await server.answer(`/api/dictionaries/${added.id}`)).status).toBe(404)
})
