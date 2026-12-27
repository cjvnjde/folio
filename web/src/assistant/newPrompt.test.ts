import { expect, it } from 'vitest'
import { reusable } from './newPrompt'

const passage = (id: number) => ({ id, from: 0, to: 5, quote: 'hello' })

it('makes a blank of a passage, which belongs to one message only', () => {
  expect(reusable('Explain @quote:1 to me, and why @quote:1 matters', [passage(1)])).toBe(
    'Explain {{Quote}} to me, and why {{Quote}} matters',
  )
  expect(reusable('Compare @quote:1 with @quote:3.', [passage(1), passage(3)])).toBe(
    'Compare {{Quote 1}} with {{Quote 3}}.',
  )
})

it('keeps everything else, such as files and blanks', () => {
  const text = 'Look at @Trips/Budget.md for {{Whom?}} and @quote:2'
  expect(reusable(text)).toBe(text)
  expect(reusable(text, [passage(1)])).toBe(text)
})
