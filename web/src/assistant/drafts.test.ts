import { expect, it } from 'vitest'
import type { Thread } from '../api'
import { joinDrafts, readDrafts } from './drafts'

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
