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
  preferences: { enabled: true },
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

it('honors valid overrides and drops the effort of a disabled model, even if valid for the default', () => {
  const book = new Book(options)
  book.prompt('page', { model: 'other', reasoningEffort: 'high' })
  book.selectChat('page', 'next')
  expect(modelSettings(options, book.get('page').drafts.prompt)).toEqual({
    model: 'other',
    reasoningEffort: 'high',
  })
  expect(modelSettings(options, { text: '', model: 'removed', reasoningEffort: 'low' })).toEqual({
    model: undefined,
    reasoningEffort: undefined,
  })
  expect(modelSettings(options, { text: '', model: 'fast', reasoningEffort: 'high' })).toEqual({
    model: 'fast',
    reasoningEffort: undefined,
  })
})

it('keeps an explicit image comment separate from an edit across draft changes', () => {
  const book = new Book(options)
  book.input('page', 'image', 'make blue', true)
  book.input('page', 'other', 'plain comment')
  expect(book.get('page').drafts.inputs.image).toEqual({ text: 'make blue', image: true })
  book.input('page', 'image', 'make blue', false)
  expect(book.get('page').drafts.inputs.image.image).toBe(false)
})
