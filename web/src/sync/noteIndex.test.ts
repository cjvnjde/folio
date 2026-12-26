import { expect, it } from 'vitest'
import { LocalIndex } from './localIndex'
import linkCases from './links.cases.json'
import cases from './noteIndex.cases.json'
import { noteTags } from '../markdown/noteTags'
import type { Document, Entry } from '../api'

const files = [
  { id: 'n', path: 'n.md', kind: 'note', hash: 'a' },
  { id: 'old', path: 'Old.md', kind: 'note', hash: 'b' },
] as Entry[]

// internal/links/cases_test.go checks the same file: the tags of a note and its
// links to Old.md, with their UTF-16 offsets. Offline search has to find what
// the server finds.
it.each(cases)('finds the tags and links of $text', async ({ text, tags, links }) => {
  const note = { ...files[0], text } as Document
  const index = new LocalIndex({ document: async () => note, allDocuments: async () => [note] })
  await index.refresh(files, () => new Map())
  expect(Object.fromEntries(noteTags(text).map(({ name, from }) => [name, from]))).toEqual(tags)
  const found = (await index.links('old', files, files)).hits.map((hit) => hit.from)
  expect(found.sort((a, b) => a - b)).toEqual(links)
})

// internal/links/cases_test.go checks this one too: where the links of docs/Page.md lead.
it.each(linkCases)('finds $name', async ({ files, text, links }) => {
  const note = { id: 'page', path: 'docs/Page.md', kind: 'note', hash: 'a', text } as Document
  const entries = Object.entries(files).map(([id, path]) => ({ id, path, kind: 'asset', hash: 'b' }) as Entry)
  const index = new LocalIndex({ document: async () => note, allDocuments: async () => [note] })
  await index.refresh([note], () => new Map())
  const found = await Promise.all(
    entries.map(async ({ id }) => {
      const { hits } = await index.links(id, [note], [note, ...entries])
      return hits.map(({ from }) => ({ id, from }))
    }),
  )
  const leads = found.flat().sort((a, b) => a.from - b.from)
  expect(leads.map(({ id }) => id)).toEqual(links)
})
