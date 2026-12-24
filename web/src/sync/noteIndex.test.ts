import { expect, it } from 'vitest'
import { LocalIndex } from './localIndex'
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
