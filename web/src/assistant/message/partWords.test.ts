import { expect, it } from 'vitest'
import type { Entry } from '../../api'
import { partBlocks, partWords, selectedPart } from './partWords'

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

it('gives all words of a part in paragraphs, without the signs of Markdown', () => {
  const quote = [
    'proof came out **too dark**.',
    '## Cover',
    '- Matte [paper](a.md)\n- Glossy',
    '```js\nif (a)\n  b()\n```',
  ]
  const note = `The first ${quote.join('\n\n')}\n`
  expect(partBlocks({ from: 10, to: note.length - 1, quote: quote.join('\n\n') }, note)).toEqual([
    { text: 'proof came out too dark.' },
    { text: 'Cover', look: 'heading' },
    { text: '• Matte paper', look: 'item' },
    { text: '• Glossy', look: 'item' },
    { text: 'if (a)\n  b()', look: 'code' },
  ])
  // Only signs are better than nothing.
  expect(partBlocks(words('---'), 'ab ---')).toEqual([{ text: '---' }])
})

it('keeps code and the words of a file as they are', () => {
  const code = '__init__ = a * b * c'
  const note = `\`\`\`py\n${code}\n\`\`\``
  const part = { from: 6, to: 6 + code.length, quote: code }
  expect(partBlocks(part, note)).toEqual([{ text: code, look: 'code' }])
  // Also after something was written above it.
  expect(partBlocks(part, `New\n\n${note}`)).toEqual([{ text: code, look: 'code' }])
  expect(partBlocks({ ...part, file: 'log' }, note)).toEqual([{ text: code }])
})
