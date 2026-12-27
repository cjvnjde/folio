// @vitest-environment jsdom
import '../testing/testDom'
import { undo } from '@codemirror/commands'
import { expect, it } from 'vitest'
import type { Entry } from '../../api'
import { openEditor } from '../testing/testMount'
import { addQuote, placeOfQuote, quotesFrom, removalOfQuote } from './paperQuotes'

const paper = { id: 'paper', path: 'Papers/My paper (2).pdf', kind: 'asset', size: 9, hash: 'h' } as Entry
const other = { id: 'other', path: 'Papers/Other.pdf', kind: 'asset', size: 9, hash: 'h' } as Entry
const entries = [paper, other]
const link = 'Papers/My%20paper%20%282%29.pdf'

async function open(text: string) {
  const { view, saved } = await openEditor(text, { entries })
  const around = { path: 'note.md', entries }
  return {
    view,
    saved,
    quotes: () => quotesFrom(view.state, paper.id, around),
    add: (words: string, page: number) => addQuote(view, paper, { words, page }, around),
    /** The Markdown of a quote. */
    source: (words: string, page?: number) => {
      const place = placeOfQuote(view.state, paper.id, { words, page }, around)
      return place && view.state.sliceDoc(place.from, place.to)
    },
    remove: (words: string, page?: number) => {
      const changes = removalOfQuote(view.state, paper.id, { words, page }, around)
      if (changes) view.dispatch({ changes })
      return !!changes
    },
  }
}

it('finds what a note quotes from a PDF, also as a source with the exact words', async () => {
  const { quotes } = await open(`Tests help [Paper](${link}#page=2 "after one \\"long\\" week").

> Feedback made the **difference** larger
> for hard questions.
> [My paper, page 3](${link}#page=3)

> Not from there. [Other](Papers/Other.pdf#page=1)

![](${link})

See [the paper](${link}#page=4).
`)
  expect(quotes()).toEqual([
    { words: 'after one "long" week', page: 2 },
    { words: 'Feedback made the difference larger\nfor hard questions.', page: 3 },
  ])
})

it('adds quotes below the PDF in the order in which they were chosen, each as a step to undo', async () => {
  const { view, saved, add, quotes } = await open(`Text.\n\n![](${link})\n\n## Next\n`)
  add('First *one*', 2)
  add('2. Second', 1)
  const from = (page: number) => `> [My paper (2), page ${page}](${link}#page=${page})`
  const first = `Text.\n\n![](${link})\n\n> First \\*one\\*\n${from(2)}\n`
  expect(saved()).toBe(`${first}\n> 2\\. Second\n${from(1)}\n\n## Next\n`)
  expect(quotes().map(({ words }) => words)).toEqual(['First *one*', '2. Second'])
  undo(view)
  expect(saved()).toBe(`${first}\n## Next\n`)
})

it('adds a quote at the end of a note that does not show the PDF', async () => {
  const { saved, add } = await open('Text.')
  add('Words', 7)
  expect(saved()).toBe(`Text.\n\n> Words\n> [My paper (2), page 7](${link}#page=7)`)
})

it('takes a quote out as it was added, and nothing else with it', async () => {
  const note = `Text.\n\n![](${link})\n`
  const { saved, add, source, remove } = await open(note)
  add('First', 2)
  add('Second *one*', 1)
  expect(source('First', 2)).toBe(`> First\n> [My paper (2), page 2](${link}#page=2)`)
  // The page belongs to it.
  expect(source('First', 1)).toBeUndefined()
  expect(remove('First', 1)).toBe(false)
  expect(remove('First', 2)).toBe(true)
  expect(remove('Second *one*', 1)).toBe(true)
  expect(saved()).toBe(note)
})

it.each([
  ['my words below it', `> Words\n> [Paper](${link}#page=1)\n> My thought.\n`],
  ['my words above it', `> My thought.\n>\n> Words\n> [Paper](${link}#page=1)\n`],
  ['another quote in it', `> Words\n> [Paper](${link}#page=1)\n> More [Paper](${link}#page=2)\n`],
  ['a list around it', `- > Words\n  > [Paper](${link}#page=1)\n`],
  ['no block of its own', `So it is [Paper](${link}#page=1 "Words").\n`],
])('leaves a quote alone that has %s', async (_, text) => {
  const { quotes, remove, saved } = await open(text)
  const { words, page } = quotes()[0]
  expect(remove(words, page)).toBe(false)
  expect(saved()).toBe(text)
})
