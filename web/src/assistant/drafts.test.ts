import { describe, expect, it } from 'vitest'
import type { Thread } from '../api'
import { followText, joinDrafts, joinWaiting, readDrafts } from './drafts'

const comment = { id: 'a', from: 0, to: 3, quote: 'one' } as Thread

it('reads drafts from before prompts and pages could hold several passages', () => {
  const stored = {
    prompt: { text: 'Shorten it', selection: { from: 4, to: 7, quote: 'two' } },
    inputs: { a: { text: 'Why?' } },
    unsaved: comment,
  }
  expect(readDrafts(stored)).toEqual({
    prompt: {
      text: '@selection:1 Shorten it',
      passages: [{ id: 1, from: 4, to: 7, quote: 'two' }],
    },
    queue: [],
    inputs: { a: { text: 'Why?' } },
    comments: [comment],
  })
})

it('keeps the texts and passages of a prompt that is written while a stored one loads', () => {
  const passages = [{ id: 1, from: 0, to: 3, quote: 'one' }]
  const stored = {
    prompt: { text: 'Shorten @selection:1', passages, model: 'fast' },
    queue: [{ id: 'q', conversationId: 'c', text: 'And then' }],
    inputs: { a: { text: 'Why' } },
    comments: [comment],
  }
  const untouched = { prompt: { text: '' }, queue: [], inputs: {}, comments: [] }
  expect(joinDrafts(stored, untouched)).toEqual(stored)
  expect(joinDrafts(stored, { ...untouched, inputs: { a: { text: 'now?' } } }).inputs.a.text).toBe(
    'Why\nnow?',
  )
  const quoting = { text: 'Explain @selection:1', passages: [{ id: 1, from: 4, to: 7, quote: 'two' }] }
  expect(joinDrafts(stored, { ...untouched, prompt: quoting }).prompt).toEqual({
    text: 'Shorten @selection:1\nExplain @selection:2',
    passages: [...passages, { ...quoting.passages[0], id: 2 }],
    model: 'fast',
  })
})

it('makes one message of two that wait, in which every selection keeps its meaning', () => {
  const [one, two, three] = ['one', 'two', 'three'].map((quote, at) => ({
    from: at * 4,
    to: at * 4 + 3,
    quote,
  }))
  const first = { id: 'a', conversationId: 'c', model: 'fast' }
  const second = { id: 'b', conversationId: 'c', model: 'slow' }
  expect(
    joinWaiting(
      { ...first, text: 'Explain @selection:1 ', passages: [{ id: 1, ...one }] },
      {
        ...second,
        text: 'Compare @selection:1, @selection:2 and @selection:3',
        passages: [
          { id: 1, ...two },
          { id: 2, ...one },
          { id: 3, ...three },
        ],
      },
    ),
  ).toEqual({
    id: 'a',
    conversationId: 'c',
    model: 'slow',
    text: 'Explain @selection:1\n\nCompare @selection:3, @selection:1 and @selection:2',
    passages: [
      { id: 1, ...one },
      { id: 2, ...three },
      { id: 3, ...two },
    ],
  })
  const plain = joinWaiting({ ...first, text: 'One' }, { ...second, text: 'Two' })
  expect(plain).toMatchObject({ text: 'One\n\nTwo', passages: undefined })
  // The file that is open last is the one that counts.
  const open = { ...first, text: 'One', open: { id: 'paper', page: 1 } }
  expect(joinWaiting(open, { ...second, text: 'Two' }).open).toEqual({ id: 'paper', page: 1 })
  const table = { ...second, text: 'Two', open: { id: 'table' } }
  expect(joinWaiting(open, table).open).toEqual({ id: 'table' })
})

describe('while the note is edited', () => {
  const text = 'intro\n\none two one'
  const passage = { id: 1, from: 11, to: 14, quote: 'two' }
  const draft = { ...comment, from: 7, to: 10, prefix: 'intro\n\n', suffix: ' two one' }
  const drafts = {
    prompt: { text: 'Explain @selection:1', passages: [passage] },
    queue: [{ id: 'q', conversationId: 'c', text: 'Why @selection:1', passages: [passage] }],
    inputs: {},
    comments: [draft],
  }

  it('keeps comments and quoted passages at their text', () => {
    const after = 'An ' + text
    const { comments, prompt, queue } = followText(drafts, text, after)
    expect(comments).toEqual([{ ...draft, from: 10, to: 13 }])
    expect(prompt.passages).toEqual([{ ...passage, from: 14, to: 17 }])
    expect(queue[0].passages).toEqual([{ ...passage, from: 14, to: 17 }])
    expect(followText(drafts, text, text + '!')).toBe(drafts)
  })

  it('leaves the words of a file alone', () => {
    const paper = { id: 2, from: 0, to: 0, quote: 'two', file: 'paper' }
    const mixed = { ...drafts, prompt: { text: '', passages: [passage, paper] } }
    expect(followText(mixed, text, 'An ' + text).prompt.passages).toEqual([
      { ...passage, from: 14, to: 17 },
      paper,
    ])
  })

  it('finds a passage again when an edit inside it is undone, and never another copy of it', () => {
    const broken = 'intro\n\noXne two one'
    const edited = followText(drafts, text, broken)
    expect(edited.comments).toEqual([draft])
    const later = followText(edited, broken, 'An ' + broken)
    expect(followText(later, 'An ' + broken, 'An ' + text).comments).toEqual([{ ...draft, from: 10, to: 13 }])
  })
})
