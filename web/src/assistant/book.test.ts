import { expect, it, vi } from 'vitest'
import type { Document, Entry, Thread } from '../api'
import type { Patch } from '../markdown/passages'
import type { AssistantProps } from './types'
import { Book, modelSettings } from './book'
import { commentOnImage } from './images'

vi.mock('./images', () => ({ commentOnImage: vi.fn() }))

const ai: AssistantProps['session']['ai'] = {
  configured: true,
  endpoint: 'example.org',
  model: 'server',
  models: { server: ['low'], other: ['low', 'high'], fast: [] },
  imageModel: '',
  imageModels: [],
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

it('preserves independent comment drafts without a separate image mode', () => {
  const book = new Book(options)
  book.input('page', 'image', 'make blue')
  book.input('page', 'other', 'plain comment')
  expect(book.get('page').drafts.inputs.image).toEqual({ text: 'make blue' })
})

it('adds the reply to the thread as the edit left it, not as last rendered', async () => {
  const quote = '![[cat.png]]'
  const thread: Thread = {
    id: 'a',
    documentId: 'page',
    baseRevision: 1,
    from: 0,
    to: quote.length,
    quote,
    visible: quote,
    prefix: '',
    suffix: '',
    status: 'open',
    updatedAt: '',
    messages: [],
  }
  const image = { id: 'pic', path: 'cat.png', kind: 'asset', hash: 'one' } as Entry
  // The store changes at once. The rendered copy in `doc` stays behind.
  let live: Document = {
    id: 'page',
    kind: 'note',
    path: 'Page.md',
    text: quote,
    size: 12,
    hash: '',
    revision: 1,
    threads: [thread],
  }
  const vault = {
    doc: live,
    entries: [image],
    online: true,
    flush: async () => {},
    sync: async () => {},
    read: async () => live,
    thread: async (next: Thread) => {
      if (live.text.slice(next.from, next.to) !== next.quote) throw new Error('The passage changed.')
      live = { ...live, threads: [next] }
    },
  }
  const editor = {
    getText: () => live.text,
    apply(_base: string, patches: Patch[], mapped: (patches: Patch[]) => void) {
      const [{ from, to, replacement }] = patches
      const text = live.text.slice(0, from) + replacement + live.text.slice(to)
      live = { ...live, text, threads: [{ ...live.threads[0], status: 'detached' }] }
      mapped(patches)
      return true
    },
  }
  vi.mocked(commentOnImage).mockImplementationOnce(async () => {
    // The posted comment renders while the assistant works, its edit does not.
    vault.doc = live
    return {
      reply: 'Done.',
      edits: [{ from: 3, to: 10, expected: 'cat.png', replacement: 'cat-drawing.png' }],
    }
  })
  const book = new Book({
    ...fixture,
    vault,
    editor: { current: editor },
    onError: vi.fn(),
  } as unknown as AssistantProps)
  book.input('page', 'a', 'Underline the title')
  await book.submit(live, thread, { image })
  expect(book.get('page').errors.a).toBe('')
  expect(live.text).toBe('![[cat-drawing.png]]')
  expect(live.threads[0]).toMatchObject({ quote: '![[cat-drawing.png]]', status: 'open' })
  expect(live.threads[0].messages.map((m) => m.text)).toEqual(['Underline the title', 'Done.'])
})
