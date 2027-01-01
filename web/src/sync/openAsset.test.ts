import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sha256 } from '../lib/sha256'
import { Client } from './client'
import { Repository } from './storage'
import { edit, FakeServer, session } from './testing'

const clients: Client[] = []
const name = 'Plan.excalidraw'

/** A client that has seen everything the server has. */
async function start(server: FakeServer, s = server.session) {
  const client = new Client(s)
  client.start()
  clients.push(client)
  await status(client, 'Synced')
  return client
}
const status = (client: Client, wanted: string) =>
  vi.waitFor(() => expect(client.snapshot().status).toBe(wanted), { interval: 5 })

/** The canvas on the page of a client. */
async function canvas(client: Client) {
  const page = { text: '', read: () => page.text, show: vi.fn((text: string) => void (page.text = text)) }
  const file = await client.snapshot().openAsset(name, page)
  page.text = file.text
  return {
    page,
    close: file.close,
    draw: (text: string) => {
      page.text = text
      file.changed()
    },
  }
}
const stored = async (client: Client) => {
  const response = await fetch(await client.snapshot().assetURL(name))
  return response.text()
}
const pending = async (server: FakeServer) => {
  const repo = new Repository()
  return (await repo.start(server.session)).pending
}
const away = () => Response.json({ error: 'Bad gateway' }, { status: 502 })

const urls = new Map<string, Blob>()
beforeEach(() => {
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
  vi.stubGlobal('location', { reload: vi.fn() })
  vi.stubGlobal('navigator', { onLine: true, locks: navigator.locks })
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    const url = `blob:${urls.size}`
    urls.set(url, blob as Blob)
    return url
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const client of clients.splice(0)) client.stop()
  vi.unstubAllGlobals()
})

/** A server with a canvas and a note that shows it. */
function serve(vault: string, trusted = true) {
  const server = new FakeServer(session(vault, trusted), { 'A.md': `![](${name})` })
  server.attach(name, 'v1')
  server.intercept = (path) => (urls.has(path) ? new Response(urls.get(path)) : undefined)
  return server
}

it.each([true, false])('saves a canvas to its file, on a trusted device: %s', async (trusted) => {
  const server = serve(`save-${trusted}`, trusted)
  const client = await start(server)
  const { draw, close } = await canvas(client)
  draw('v2')
  expect(client.snapshot().status).toBe('Saving locally')
  await close()
  expect(await stored(client)).toBe('v2')
  await client.snapshot().sync()
  expect(server.files.get(name)).toMatchObject({ text: 'v2', revision: 2 })
  expect(server.stored[0]).not.toHaveProperty('file')
  const [entry] = client.snapshot().entries.filter((e) => e.path === name)
  expect(entry).toMatchObject({ revision: 2, hash: await sha256('v2'), size: 2 })
  // It has the new version already.
  expect(await stored(client)).toBe('v2')
  expect(server.requests.filter((path) => path.startsWith('/api/assets/')).length).toBeLessThanOrEqual(1)
})

it('saves nothing when nothing is different', async () => {
  const server = serve('same')
  const client = await start(server)
  const first = await canvas(client)
  first.draw('v2')
  await first.close()
  await client.snapshot().sync()
  const { draw, close } = await canvas(client)
  draw('v3')
  draw('v2')
  await close()
  expect(client.snapshot()).toMatchObject({ pending: 0, status: 'Synced' })
})

it('changes a canvas that is not open, and reads what is not saved yet of one that is', async () => {
  const server = serve('other')
  const client = await start(server)
  const { readAsset, editAsset } = client.snapshot()
  await editAsset(name, async (text) => text + ' and more')
  expect(await readAsset(name)).toBe('v1 and more')
  await client.snapshot().sync()
  expect(server.files.get(name)).toMatchObject({ text: 'v1 and more', revision: 2 })
  const { draw } = await canvas(client)
  draw('v3')
  expect(await readAsset(name)).toBe('v3')
})

it('opens a canvas with what the page before it is still storing', async () => {
  const client = await start(serve('back'))
  const before = await canvas(client)
  before.draw('v2')
  const closed = before.close()
  const { page } = await canvas(client)
  expect(page.text).toBe('v2')
  await closed
})

it('makes a change to a canvas again when another one came first', async () => {
  const server = serve('race')
  const client = await start(server)
  const { editAsset } = client.snapshot()
  let first: Promise<void> | undefined
  await editAsset(name, async (text) => {
    await (first ??= editAsset(name, async (text) => text + ' one'))
    return text + ' two'
  })
  expect(await stored(client)).toBe('v1 one two')
})

it('keeps one version of what is drawn offline, also after a reload', async () => {
  const server = serve('offline')
  let client = await start(server)
  const { intercept } = server
  server.intercept = away
  let { draw } = await canvas(client)
  for (const text of ['v2', 'v3']) {
    draw(text)
    await client.snapshot().flush()
  }
  draw('v4')
  client.stop()
  // The next page finds nothing if it looks before the last version is stored.
  const last = await sha256('v4')
  await vi.waitFor(async () => expect((await pending(server)).map((op) => op.file!.hash)).toEqual([last]))
  client = new Client(server.session)
  clients.push(client)
  client.start()
  await vi.waitFor(() => expect(client.snapshot().entries).toHaveLength(2))
  ;({ draw } = await canvas(client))
  draw('v5')
  await client.snapshot().flush()
  expect(await pending(server)).toMatchObject([{ baseRevision: 1, file: { hash: await sha256('v5') } }])
  server.intercept = intercept
  await client.snapshot().sync()
  expect(server.stored).toHaveLength(1)
  expect(server.files.get(name)?.text).toBe('v5')
})

it('never changes or loses a version that the server may have', async () => {
  const server = serve('lost-answer')
  const client = await start(server)
  const { intercept } = server
  const { draw } = await canvas(client)
  // The first upload arrives, but its answer doesn't.
  const sent: string[] = []
  server.intercept = async (path, init) => {
    if (path !== '/api/assets') return intercept(path, init)
    sent.push(await ((init.body as FormData).get('file') as File).text())
    if (sent.length > 1) return undefined
    void server.intercept(path, init)
    throw new TypeError('Connection lost')
  }
  draw('v2')
  await expect(client.snapshot().sync()).rejects.toThrow()
  draw('v3')
  await client.snapshot().flush()
  const [first, second] = await pending(server)
  expect(second.parentOpId).toBe(first.opId)
  // More is drawn while the first one is sent again.
  const accept = vi.spyOn(Repository.prototype, 'accept')
  await client.snapshot().sync()
  expect(accept.mock.calls.length).toBeGreaterThan(1)
  expect(sent.filter((text, i) => text !== sent[i - 1])).toEqual(['v2', 'v3'])
  expect(server.files.get(name)?.text).toBe('v3')
  expect(await stored(client)).toBe('v3')
})

it('sends the next version when one was drawn during the upload', async () => {
  const server = serve('during')
  const client = await start(server)
  const { intercept } = server
  const { draw } = await canvas(client)
  server.intercept = async (path, init) => {
    if (path === '/api/assets' && server.stored.length === 0) {
      draw('v3')
      await client.snapshot().flush()
    }
    return intercept(path, init)
  }
  draw('v2')
  await client.snapshot().sync()
  expect(await stored(client)).toBe('v3')
  await client.snapshot().sync()
  expect(server.stored.map((op) => op.parentOpId)).toEqual([undefined, server.stored[0].opId])
  expect(server.files.get(name)?.text).toBe('v3')
})

it('keeps a canvas under way while the offline copy downloads the version before it', async () => {
  const server = serve('download')
  const client = await start(server)
  const { draw } = await canvas(client)
  const { intercept } = server
  server.intercept = (path, init) => (path === '/api/assets' ? away() : intercept(path, init))
  draw('mine')
  await client.snapshot().flush()
  server.attach(name, 'theirs')
  await client
    .snapshot()
    .sync()
    .catch(() => {})
  const repo = new Repository()
  const { pending: queue } = await repo.start(server.session)
  await repo.pin({ ...client.snapshot().entries[1], hash: 'theirs' }, new Blob(['theirs']))
  await repo.configure([''])
  expect(await (await repo.blob(queue[0].opId))?.blob.text()).toBe('mine')
  server.intercept = intercept
  await client.snapshot().sync()
  expect(server.files.get(name)?.text).toBe('mine')
})

it('shows what another device drew, but never over something unsaved', async () => {
  const server = serve('two-devices')
  const client = await start(server)
  const { page, draw } = await canvas(client)
  server.attach(name, 'theirs')
  await client.snapshot().sync()
  await vi.waitFor(() => expect(page.text).toBe('theirs'))

  server.attach(name, 'theirs again')
  const { intercept } = server
  server.intercept = (path, init) => {
    // While the change is on its way here, the owner goes on.
    if (path.startsWith('/api/changes')) draw('mine')
    return intercept(path, init)
  }
  await client.snapshot().sync()
  server.intercept = intercept
  expect(page.show).toHaveBeenCalledTimes(1)
  expect(page.text).toBe('mine')
  await client.snapshot().sync()
  // The server knows that this didn't start from the last version.
  expect(server.stored[0].baseRevision).toBe(2)
})

it('sends a canvas under way once a minute', async () => {
  const server = serve('minute', false)
  const client = await start(server)
  const { draw } = await canvas(client)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  for (let second = 0; second < 58; second++) {
    draw(`at ${second}`)
    await vi.advanceTimersByTimeAsync(1000)
    // The clock is a fake, but storing takes real time.
    await client.snapshot().flush()
  }
  expect(server.stored).toHaveLength(0)
  expect(client.snapshot().pending).toBe(1)
  await vi.advanceTimersByTimeAsync(10_000)
  await vi.waitFor(() => expect(server.stored).toHaveLength(1))
  expect(server.files.get(name)?.text).toBe('at 57')
})

it('does not hold back a note when the server rejects a canvas in it', async () => {
  const server = serve('rejected')
  const client = await start(server)
  await client.snapshot().open('A.md')
  const { draw, close } = await canvas(client)
  const { intercept } = server
  server.intercept = (path, init) =>
    path === '/api/assets'
      ? Response.json({ error: 'File too large' }, { status: 413 })
      : intercept(path, init)
  draw('v2')
  await close()
  client.snapshot().edit('A.md', `![](${name}) and more`)
  await client.snapshot().sync()
  expect(server.files.get('A.md')?.text).toBe(`![](${name}) and more`)
  expect(client.snapshot().status).toBe('Needs recovery')
  expect(await stored(client)).toBe('v2')
})

it('puts a canvas with its last lines into the trash, under its new name', async () => {
  const server = serve('trash')
  const client = await start(server)
  const { draw } = await canvas(client)
  await client.snapshot().move(name, 'New.excalidraw')
  draw('v2')
  await client.snapshot().trash(name)
  const [entry] = client.snapshot().entries.filter((e) => e.id === name)
  expect(entry).toMatchObject({ path: 'New.excalidraw', deleted: true, revision: 1 })
  await client.snapshot().sync()
  expect(server.stored.map((op) => op.kind)).toEqual(['move', 'asset', 'trash'])
  expect(server.files.get(name)).toMatchObject({ text: 'v2', deleted: true, path: 'New.excalidraw' })
})

it('keeps a canvas open that this device has no room for', async () => {
  const server = serve('full')
  const client = await start(server)
  const { draw, close } = await canvas(client)
  const full = vi.spyOn(Repository.prototype, 'append')
  full.mockRejectedValue(new DOMException('', 'QuotaExceededError'))
  draw('v2')
  await expect(close()).rejects.toThrow()
  expect(client.snapshot().status).toBe('Storage full')
  full.mockRestore()
  await close()
  await client.snapshot().sync()
  expect(server.files.get(name)?.text).toBe('v2')
})

it('lets go of a canvas that is too large to save, once nothing shows it any more', async () => {
  const server = serve('large')
  const client = await start(server, { ...server.session, uploadLimit: 8 })
  const { draw, close } = await canvas(client)
  draw('much too large')
  await status(client, 'Not saved')
  // On its page, the owner can still take something out of it.
  await expect(close()).rejects.toThrow('exceeds the upload limit')
  expect(await client.snapshot().readAsset(name)).toBe('much too large')
  await expect(close(true)).rejects.toThrow('exceeds the upload limit')
  expect(client.snapshot()).toMatchObject({ error: '', pending: 0, status: 'Synced' })
  await client.snapshot().move('A.md', 'B.md')
  const next = await canvas(client)
  expect(next.page.text).toBe('v1')
  next.draw('small')
  await next.close()
  expect(await stored(client)).toBe('small')
})

it('keeps a canvas that nothing shows any more until this device has room for it', async () => {
  const server = serve('full-gone')
  const client = await start(server)
  const { draw, close } = await canvas(client)
  const full = vi.spyOn(Repository.prototype, 'append')
  full.mockRejectedValue(new DOMException('', 'QuotaExceededError'))
  draw('v2')
  await expect(close(true)).rejects.toThrow()
  expect(client.snapshot().status).toBe('Storage full')
  full.mockRestore()
  await client.snapshot().sync()
  expect(server.files.get(name)?.text).toBe('v2')
})

it('keeps the byte order mark of a text file', async () => {
  const server = serve('mark')
  server.files.get(name)!.text = '\uFEFFv1'
  const client = await start(server)
  const { page, draw, close } = await canvas(client)
  expect(page.text).toBe('v1')
  draw('v2')
  await close()
  const bytes = async () => {
    const response = await fetch(await client.snapshot().assetURL(name))
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer())
  }
  expect(await bytes()).toBe('\uFEFFv2')
  await client.snapshot().editAsset(name, async (text) => text + '!')
  expect(await bytes()).toBe('\uFEFFv2!')
})

it('does not open text that is not in UTF-8', async () => {
  const server = serve('latin', false)
  const { intercept } = server
  server.intercept = (path, ...rest) =>
    path.startsWith('/api/assets/')
      ? new Response(new Uint8Array([0x63, 0xe9]), { headers: { ETag: `"${server.files.get(name)!.hash}"` } })
      : intercept(path, ...rest)
  const client = await start(server)
  await expect(canvas(client)).rejects.toThrow('its text is not in UTF-8')
})

it('changes a file that this device just took out of the trash, but has never downloaded', async () => {
  const server = serve('restored')
  const { text, baseText, ...rest } = edit
  server.receive([{ ...rest, kind: 'trash', entityId: name, deviceSequence: 1 }])
  const client = await start(server)
  const { restore, readAsset, editAsset, sync } = client.snapshot()
  await expect(readAsset(name)).rejects.toThrow('in the trash')
  await restore(name)
  await editAsset(name, async (text) => text + ' and more')
  await sync()
  expect(server.files.get(name)).toMatchObject({ text: 'v1 and more', deleted: false })
})

it('refreshes the open page immediately when editAsset updates it', async () => {
  const server = serve('edit-open')
  const client = await start(server)
  const { page } = await canvas(client)
  await client.snapshot().editAsset(name, async () => 'restored')
  expect(page.show).toHaveBeenCalledWith('restored')
  expect(page.text).toBe('restored')
})
