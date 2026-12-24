import { afterEach, expect, it, vi } from 'vitest'
import { fetchNotes } from './fetchNotes'
import { FakeServer, session } from './testing'

const signal = new AbortController().signal
const ids = Array.from({ length: 250 }, (_, i) => `${i}.md`)

afterEach(() => vi.unstubAllGlobals())

async function fetched(server: FakeServer) {
  const found: string[] = []
  await fetchNotes(ids, signal, (docs) => void found.push(...docs.map((doc) => doc.id)))
  return { found: found.toSorted((a, b) => ids.indexOf(a) - ids.indexOf(b)), asked: server.requests.length }
}

const vault = () => new FakeServer(session('notes'), Object.fromEntries(ids.map((id) => [id, id])))

it('brings many notes with a few requests, and leaves out what is gone', async () => {
  const server = vault()
  server.purge('7.md')
  const { found, asked } = await fetched(server)
  expect(found).toEqual(ids.filter((id) => id !== '7.md'))
  expect(asked).toBe(3)
})

it('asks again for the rest of an answer that ends early', async () => {
  const server = vault()
  server.purge('99.md')
  server.intercept = (_, init) => {
    const asked = (JSON.parse(init.body as string) as { ids: string[] }).ids
    return Response.json(asked.flatMap((id) => server.files.get(id) ?? []).slice(0, 40))
  }
  const { found, asked } = await fetched(server)
  expect(found).toEqual(ids.filter((id) => id !== '99.md'))
  // Three for each hundred, one that finds nothing after 98.md, and two for the last fifty.
  expect(asked).toBe(9)
})
