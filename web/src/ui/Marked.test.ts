import { expect, it } from 'vitest'
import { wordPattern } from './Marked'

const parts = (text: string, query: string) => text.split(wordPattern(query)!).filter(Boolean)

it('finds each word of a query, short ones only at the start of a word', () => {
  expect(parts('Web search provider', 'web search')).toEqual(['Web', ' ', 'search', ' provider'])
  expect(parts('Find in a line', 'in line')).toEqual(['Find ', 'in', ' a ', 'line'])
})

it('has no pattern without a word', () => {
  expect(wordPattern('   ')).toBeUndefined()
})
