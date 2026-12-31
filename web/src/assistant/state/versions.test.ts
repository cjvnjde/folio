import { expect, it } from 'vitest'
import type { ChatMessage } from '../../api'
import { shownChat, type ChatEnd } from './versions'

// Each turn is "question", or "question<answer before it".
function chat(...turns: string[]) {
  const messages = turns.flatMap((turn, index): ChatMessage[] => {
    const [text, after] = turn.split('<')
    const id = String(index + 1)
    return [
      {
        id: `${id}-user`,
        author: 'user',
        text,
        at: '',
        after: after === undefined ? undefined : after && `${after}-ai`,
      },
      { id: `${id}-ai`, author: 'ai', text: `answer ${id}`, at: '' },
    ]
  })
  return { id: 'c', messages }
}
const shown = (turns: string[], end?: ChatEnd) => {
  const { messages, versions } = shownChat(chat(...turns), end)
  return [
    messages
      .filter((m) => m.author === 'ai')
      .map((m) => m.id[0])
      .join(''),
    Object.fromEntries(versions),
  ]
}

it('shows a chat without versions as it is', () => {
  expect(shown(['a', 'b', 'c'])).toEqual(['123', {}])
})

it('shows the newest version, and what the others lead to', () => {
  const turns = ['a', 'b', 'c', 'B<1', 'd']
  const versions = { ends: ['3-user', '5-user'] }
  expect(shown(turns)).toEqual(['145', { '4-user': { at: 1, ...versions } }])
  expect(shown(turns, { question: '3-user' })).toEqual(['123', { '2-user': { at: 0, ...versions } }])
})

it('tells another answer from another question', () => {
  const turns = ['a', 'a<', 'A<', 'A<']
  expect(shown(turns)).toEqual([
    '4',
    { '4-user': { at: 1, ends: ['2-user', '4-user'] }, '4-ai': { at: 1, ends: ['3-user', '4-user'] } },
  ])
  expect(shown(turns, { question: '1-user' })).toEqual([
    '1',
    { '1-user': { at: 0, ends: ['2-user', '4-user'] }, '1-ai': { at: 0, ends: ['1-user', '2-user'] } },
  ])
})

it('ends before the message that is sent again', () => {
  expect(shown(['a', 'b', 'c'], { after: '1-ai' })).toEqual(['1', {}])
  expect(shown(['a', 'b'], { after: '' })).toEqual(['', {}])
})
