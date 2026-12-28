import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { markdownSupport } from '../../markdown/grammar'
import cases from './sections.cases.json'
import { readSections } from './sections'

// The server has to find the same sections and give them the same keys, see
// internal/links/sections_test.go.
describe('the sections of a note', () => {
  it.each(cases)('$name', ({ text, sections }) => {
    const { doc } = EditorState.create({ doc: text })
    const { list } = readSections(markdownSupport.language.parser.parse(doc.toString()), doc)
    const found = list.map(({ key, open, details, head }) => ({
      key,
      ...(details && { title: doc.sliceString(details.title, head) }),
      open,
    }))
    expect(found).toEqual(sections)
  })
})
