// @vitest-environment jsdom
import '../testing/testDom'
import { undo } from '@codemirror/commands'
import { expect, it } from 'vitest'
import type { Entry } from '../../api'
import { openEditor } from '../testing/testMount'
import { addQuote, quotesFrom } from './paperQuotes'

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
