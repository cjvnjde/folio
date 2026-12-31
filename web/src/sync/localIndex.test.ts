import { expect, it, vi } from 'vitest'
import type { Document, Entry } from '../api'
import { LocalIndex } from './localIndex'

const note = (path: string, text = ''): Document => ({
  id: path,
  path,
  kind: 'note',
  text,
  hash: text,
  revision: 1,
  size: text.length,
  threads: [],
})

function device(notes: Document[]) {
  const document = vi.fn(async (id: string) => notes.find((stored) => stored.id === id))
  return { document, allDocuments: async () => notes }
}
async function index(notes: Document[]) {
  const index = new LocalIndex(device(notes))
  await index.refresh(notes, () => new Map())
  return index
}

it('keeps exact content ahead of typo matches', async () => {
  const notes = [note('A.md', 'Installation guide'), note('Setup/B.md', 'Read the instalation review')]
  const { hits, loose } = await (await index(notes)).search('instalation', '', notes)
  expect(hits.map((hit) => hit.id)).toEqual(['Setup/B.md'])
  expect(hits[0].from).toBe(9)
  expect(loose).toMatchObject([{ id: 'A.md', excerpt: 'Installation guide' }])
})

it('finds tagged notes', async () => {
  const notes = [note('a.md', 'Pack\nthe bag #Trip'), note('b.md', '#trip/hiking'), note('c.md', 'Soup')]
  const found = await index(notes)
  expect(await found.tags(notes)).toEqual({
    tags: [
      { name: 'Trip', notes: ['a.md'] },
      { name: 'trip/hiking', notes: ['b.md'] },
    ],
    partial: false,
  })
  expect(await found.withTag('trip', notes)).toEqual({
    hits: [
      { id: 'a.md', path: 'a.md', from: 13, excerpt: 'the bag #Trip' },
      { id: 'b.md', path: 'b.md', from: 0, excerpt: '#trip/hiking' },
    ],
    partial: false,
  })
})

it('cuts a long line around a tag', async () => {
  const line = 'walking '.repeat(20)
  const notes = [note('long.md', `Before\r\n${line}#trip ${line}\r\nAfter`)]
  const { hits } = await (await index(notes)).withTag('trip', notes)
  expect(hits[0].excerpt).toMatch(/^…walking walking .*walking #trip walking [^\n]*$/)
})

it('cuts no emoji in half beside a tag', async () => {
  const line = `x${'😀😀😀 '.repeat(50)}`
  const notes = [note('emoji.md', `${line}#trip ${line}`)]
  const { hits } = await (await index(notes)).withTag('trip', notes)
  expect(hits[0].excerpt).not.toMatch(/\p{Cs}/u)
  expect(hits[0].excerpt).toContain('😀 #trip x😀')
})

it('says when some notes are not on the device', async () => {
  const notes = [note('a.md', '#trip')]
  expect(await (await index(notes)).withTag('trip', [...notes, note('b.md')])).toMatchObject({
    hits: [{ id: 'a.md' }],
    partial: true,
  })
})

it('says that it has no text of documents', async () => {
  const notes = [note('a.md', 'one')]
  const found = await index(notes)
  const picture: Entry = { ...note('a.png'), kind: 'asset' }
  const report: Entry = { ...note('Work/b.docx'), kind: 'asset' }
  const partial = async (folder: string, ...entries: Entry[]) =>
    (await found.search('one', folder, [...notes, ...entries])).partial
  expect(await partial('', picture)).toBe(false)
  expect(await partial('', picture, report)).toBe(true)
  expect(await partial('Home', report)).toBe(false)
  expect(await partial('', { ...report, deleted: true })).toBe(false)
})

it('reads a note again only after it changed', async () => {
  const notes = [note('a.md', 'one'), note('b.md', 'two')]
  const repo = device(notes)
  const found = new LocalIndex(repo)
  await found.refresh(notes, () => new Map())
  notes[1] = note('b.md', 'three')
  await found.refresh(notes, () => new Map())
  expect(repo.document.mock.calls).toEqual([['a.md'], ['b.md'], ['b.md']])
  expect((await found.search('three', '', notes)).hits).toHaveLength(1)
})

it('goes back to the stored text once an edit is sent', async () => {
  const notes = [note('a.md', 'one')]
  const found = await index(notes)
  await found.refresh(notes, () => new Map([['a.md', 'typed']]))
  expect((await found.search('typed', '', notes)).hits).toHaveLength(1)
  await found.refresh(notes, () => new Map())
  expect((await found.search('typed', '', notes)).hits).toHaveLength(0)
  expect((await found.search('one', '', notes)).hits).toHaveLength(1)
})

it('finds the same backlinks as the server does', async () => {
  const source = [
    '| Page | Why |',
    '| --- | --- |',
    '| [[Plan\\|the plan]] | first |',
    '',
    '[escaped](a\\_b.md), [entity](R&amp;D.md) and `[[Notes]]`',
  ].join('\n')
  const notes = [note('From.md', source), note('Plan.md'), note('a_b.md'), note('R&D.md'), note('Notes.md')]
  const found = await index(notes)
  const from = async (id: string) => (await found.links(id, notes, notes)).hits.map((hit) => hit.path)
  expect(await from('Plan.md')).toEqual(['From.md'])
  expect(await from('a_b.md')).toEqual(['From.md'])
  expect(await from('R&D.md')).toEqual(['From.md'])
  expect(await from('Notes.md')).toEqual([])
})

it('stops when a newer search starts', async () => {
  const notes = [note('a.md', 'one')]
  const controller = new AbortController()
  controller.abort()
  const found = await index(notes)
  await expect(found.search('one', '', notes, controller.signal)).rejects.toThrow('abort')
})
