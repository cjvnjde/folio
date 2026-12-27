import { expect, it } from 'vitest'
import type { Entry } from '../api'
import { partWords, selectedPart } from './partWords'

const cat: Entry = {
  id: 'cat',
  kind: 'asset',
  path: 'Trips/cat.png',
  revision: 1,
  hash: '',
  size: 1,
}
const words = (quote: string) => ({ from: 3, to: 3 + quote.length, quote })

it('takes a selected picture as one, and other things as words', () => {
  const at = (quote: string) => selectedPart(words(quote), 'Trips/Note.md', [cat])
  expect(at('![A cat](cat.png)')).toEqual({ from: 0, to: 0, quote: '', file: 'cat', image: true })
  for (const quote of ['a cat', '![A cat](cat.png) and more', '![Gone](dog.png)'])
    expect(at(quote)).toEqual(words(quote))
  // It is something in a file already.
  const cell = { ...words('![A cat](cat.png)'), file: 'table' }
  expect(selectedPart(cell, 'Trips/Note.md', [cat])).toBe(cell)
})

it('gives the words of a part on one line', () => {
  expect(partWords(words('**Three** high\nlakes'))).toBe('Three high lakes')
  // A file is not Markdown.
  expect(partWords({ ...words('a **b**\n c'), file: 'log' })).toBe('a **b** c')
  expect(partWords({ from: 0, to: 0, quote: '', file: 'cat', image: true })).toBe('')
})
