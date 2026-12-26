import { expect, it } from 'vitest'
import type { Thread } from '../api'
import { threadPreview } from './threadCaption'

const thread = (...texts: string[]) => ({ messages: texts.map((text) => ({ text })) }) as Thread

it('shows the last message as plain text in one line', () => {
  expect(threadPreview(thread('Why?', '# Yes\n\n- **Two** [reasons](https://example.org)'), '')).toBe(
    'Yes • Two reasons',
  )
  expect(threadPreview(thread(), '')).toBe('')
})

it('shows the message with the words that someone looks for, and starts close to them', () => {
  const long = 'The upper garden has many steps, and the lower loop is paved.'
  expect(threadPreview(thread('A stroller?', long, 'Thanks'), 'stroller')).toBe('A stroller?')
  expect(threadPreview(thread('A stroller?', long, 'Thanks'), 'lower')).toBe(
    '…steps, and the lower loop is paved.',
  )
  // The words are in the passage.
  expect(threadPreview(thread('A stroller?', 'Thanks'), 'path')).toBe('Thanks')
})
