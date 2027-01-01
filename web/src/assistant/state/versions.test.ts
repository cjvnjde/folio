import { expect, it } from 'vitest'
import type { ChatMessage } from '../../api'
import { ChatTree, type OpenTurn } from './versions'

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
const shown = (turns: string[], through?: string, open?: OpenTurn[]) => {
  const { messages, versions } = new ChatTree(chat(...turns), open).show(through)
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
  expect(shown(turns, '3-user')).toEqual(['123', { '2-user': { at: 0, ...versions } }])
})

it('tells another answer from another question', () => {
  const turns = ['a', 'a<', 'A<', 'A<']
  expect(shown(turns)).toEqual([
    '4',
    { '4-user': { at: 1, ends: ['2-user', '4-user'] }, '4-ai': { at: 1, ends: ['3-user', '4-user'] } },
  ])
  expect(shown(turns, '1-user')).toEqual([
    '1',
    { '1-user': { at: 0, ends: ['2-user', '4-user'] }, '1-ai': { at: 0, ends: ['1-user', '2-user'] } },
  ])
})

const open = (id: string, text: string, after: string, failed?: boolean): OpenTurn => ({
  question: { id: `${id}-user`, author: 'user', text, at: '' },
  after,
  failed,
})

it('has the version whose answer is on its way', () => {
  const tree = new ChatTree(chat('a', 'b'), [open('3', 'B', '1-ai'), open('4', 'c', '2-ai')])
  const old = tree.show('2-user')
  expect(old.messages.map((m) => m.text)).toEqual(['a', 'answer 1', 'b', 'answer 2', 'c'])
  expect(old.versions.get('2-user')).toEqual({ at: 0, ends: ['4-user', '3-user'] })
  expect(old.last).toBe('4-ai')
  const edited = tree.show('3-user')
  expect(edited.messages.map((m) => m.text)).toEqual(['a', 'answer 1', 'B'])
  expect(edited.last).toBe('3-ai')
  expect(tree.endAfter('1-ai')).toBe('4-ai')
})

it('tells an answer on its way from the one before it', () => {
  const { messages, versions } = new ChatTree(chat('a'), [open('2', 'a', '')]).show()
  expect(messages.map((m) => m.text)).toEqual(['a'])
  expect(Object.fromEntries(versions)).toEqual({ '2-ai': { at: 1, ends: ['1-user', '2-user'] } })
})

it('keeps a failed message only beside other versions of it', () => {
  expect(shown(['a', 'b'], undefined, [open('3', 'c', '2-ai', true)])).toEqual(['12', {}])
  const [, versions] = shown(['a', 'b'], undefined, [open('3', 'B', '1-ai', true)])
  expect(versions).toEqual({ '3-user': { at: 1, ends: ['2-user', '3-user'] } })
})
