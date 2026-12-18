import { expect, it } from 'vitest'
import type { AssistantProps, Document } from '../types'
import { Book, modelSettings } from './book'

const ai: AssistantProps['session']['ai'] = {
  configured: true,
  endpoint: 'example.org',
  model: 'server',
  models: { server: ['low'], other: ['low', 'high'], fast: [] },
}
const fixture = {
  session: { trusted: false, ai },
  preferences: { enabled: true, model: 'other', effort: 'high', imageModel: '' },
}
const options = fixture as AssistantProps

it('keeps unposted comments separate for repeated passages and resumes the right draft', () => {
  const book = new Book(options)
  const doc: Document = {
    id: 'page',
    kind: 'note',
    path: 'Page.md',
    text: 'one one',
    size: 7,
    hash: '',
    revision: 1,
    threads: [],
  }
  const first = { from: 0, to: 3, quote: 'one' }
  const second = { from: 4, to: 7, quote: 'one' }
  book.input(doc.id, book.newThread(doc, first), 'first draft')
  const later = book.newThread(doc, second)
  book.input(doc.id, later, 'second draft')
  const earlier = book.newThread(doc, first)
  expect(book.get(doc.id).drafts.inputs[earlier].text).toBe('first draft')
  book.discard(doc.id, earlier)
  expect(book.get(doc.id).drafts.inputs[later].text).toBe('second draft')
})

it('uses current device defaults across chats without freezing them into the draft', () => {
  const book = new Book(options)
  book.selectChat('page', 'next')
  const prompt = book.get('page').drafts.prompt
  expect(modelSettings(options, prompt)).toEqual({ model: 'other', reasoningEffort: 'high' })
  const changed = { ...options, preferences: { ...options.preferences, model: 'fast' } }
  expect(modelSettings(changed, prompt)).toEqual({ model: 'fast', reasoningEffort: undefined })
})

it('allows a server-model override and rejects stale model and thinking choices', () => {
  const book = new Book(options)
  book.prompt('page', { model: 'server', reasoningEffort: 'low' })
  book.selectChat('page', 'next')
  expect(modelSettings(options, book.get('page').drafts.prompt)).toEqual({
    model: undefined,
    reasoningEffort: 'low',
  })
  expect(modelSettings(options, { text: '', model: 'removed', reasoningEffort: 'obsolete' })).toEqual({
    model: 'other',
    reasoningEffort: 'high',
  })
})
