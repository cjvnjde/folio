import { expect, it } from 'vitest'
import { around, WordSearch } from './wordSearch'
import cases from './wordSearch.cases.json'

// internal/vault/search_test.go checks the same file. Offline search has to find
// what the server finds.
it.each(cases)('looks for “$query” in “$text”', ({ query, name, text, rank, from, excerpt }) => {
  const match = new WordSearch(query).match(name, text)
  expect(match?.rank ?? null).toBe(rank)
  if (match) expect(match.from).toBe(from)
  if (excerpt) expect(around(text, match!.from, match!.to)).toBe(excerpt)
})

it('shows the place with the most words', () => {
  const text = `lemon ${'x '.repeat(100)}risotto ${'y '.repeat(100)}lemon and risotto ${'z '.repeat(100)}`
  const { from, to } = new WordSearch('risotto lemon').match('', text)!
  expect(from).toBe(text.indexOf('lemon and'))
  expect(around(text, from, to)).toContain('lemon and risotto')
})

it('never cuts a character in half', () => {
  const text = '🌱'.repeat(80) + 'lemon' + '🍋'.repeat(120)
  expect(around(text, 160, 165)).toBe('…' + '🌱'.repeat(55) + 'lemon' + '🍋'.repeat(105) + '…')
})
