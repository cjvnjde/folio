import { expect, it } from 'vitest'
import { reusable } from './newPrompt'

const passage = (id: number) => ({ id, from: 0, to: 5, quote: 'hello' })

it('makes a blank of a passage, which belongs to one message only', () => {
  expect(reusable('Explain @selection:1 to me, and why @selection:1 matters', [passage(1)])).toBe(
    'Explain {{Selection}} to me, and why {{Selection}} matters',
  )
  expect(reusable('Compare @selection:1 with @selection:3.', [passage(1), passage(3)])).toBe(
    'Compare {{Selection 1}} with {{Selection 3}}.',
  )
})

it('keeps everything else, such as files and blanks', () => {
  const text = 'Look at @Trips/Budget.md for {{Whom?}} and @selection:2'
  expect(reusable(text)).toBe(text)
  expect(reusable(text, [passage(1)])).toBe(text)
})
