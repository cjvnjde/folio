import { describe, expect, it } from 'vitest'
import type { Thread } from '../api'
import { followText, joinDrafts, readDrafts } from './drafts'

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
    inputs: { a: { text: 'Why?' } },
    comments: [comment],
  })
})

it('keeps the passages of a prompt that is written while a stored one loads', () => {
  const passages = [{ id: 1, from: 0, to: 3, quote: 'one' }]
  const stored = {
    prompt: { text: 'Shorten @selection:1', passages, model: 'fast' },
    inputs: { a: { text: 'Why' } },
    comments: [comment],
  }
  const untouched = { prompt: { text: '' }, inputs: {}, comments: [] }
  expect(joinDrafts(stored, untouched)).toEqual(stored)
  expect(joinDrafts(stored, { ...untouched, inputs: { a: { text: 'now?' } } }).inputs.a.text).toBe(
    'Why\nnow?',
  )
  const quoting = { text: 'Explain @selection:1', passages: [{ id: 1, from: 4, to: 7, quote: 'two' }] }
  expect(joinDrafts(stored, { ...untouched, prompt: quoting }).prompt).toEqual(quoting)
})

describe('while the note is edited', () => {
  const text = 'intro\n\none two one'
  const passage = { id: 1, from: 11, to: 14, quote: 'two' }
  const draft = { ...comment, from: 7, to: 10, prefix: 'intro\n\n', suffix: ' two one' }
  const drafts = {
    prompt: { text: 'Explain @selection:1', passages: [passage] },
    inputs: {},
    comments: [draft],
  }

  it('keeps comments and quoted passages at their text', () => {
    const after = 'An ' + text
    const { comments, prompt } = followText(drafts, text, after)
    expect(comments).toEqual([{ ...draft, from: 10, to: 13 }])
    expect(prompt.passages).toEqual([{ ...passage, from: 14, to: 17 }])
    expect(followText(drafts, text, text + '!')).toBe(drafts)
  })

  it('finds a passage again when an edit inside it is undone, and never another copy of it', () => {
    const broken = 'intro\n\noXne two one'
    const edited = followText(drafts, text, broken)
    expect(edited.comments).toEqual([draft])
    const later = followText(edited, broken, 'An ' + broken)
    expect(followText(later, 'An ' + broken, 'An ' + text).comments).toEqual([{ ...draft, from: 10, to: 13 }])
  })
})
