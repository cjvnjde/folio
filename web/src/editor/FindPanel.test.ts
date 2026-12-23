import { Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { findMatches, findQuery } from './FindPanel'

const doc = Text.of(['C:\\new and \\n', 'c:\\NEW', '(a|b)+'])
const found = (words: string) =>
  findMatches(findQuery(words), doc)?.map(({ from, to }) => doc.sliceString(from, to))

describe('finding text in a note', () => {
  it('takes backslashes and other special characters as they are typed', () => {
    expect(found('C:\\new')).toEqual(['C:\\new', 'c:\\NEW'])
    expect(found('\\n')).toEqual(['\\n', '\\n', '\\N'])
    expect(found('(a|b)+')).toEqual(['(a|b)+'])
  })
  it('tells no matches from an empty search', () => {
    expect(found('missing')).toEqual([])
    expect(found('')).toBeUndefined()
  })
})
