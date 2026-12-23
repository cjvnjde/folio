import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Document, Entry, Thread } from '../api'
import type { Patch } from '../markdown/passages'
import type { AssistantProps } from './types'
import { Book, modelSettings } from './book'
import { commentOnImage } from './images'
import { run } from './run'

vi.mock('./run', () => ({ run: vi.fn() }))
vi.mock('./images', () => ({ commentOnImage: vi.fn() }))
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getConversations: vi.fn(async () => []),
  reportOutcome: vi.fn(async () => ({})),
}))
beforeEach(() => vi.mocked(run).mockReset())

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

// A workspace with one open note. The vault keeps what is written to it.
function workspace(text = 'hello world', revision = 1, session: object = fixture.session) {
  const doc: Document = {
    id: 'page',
    kind: 'note',
    path: 'Page.md',
    text,
    size: text.length,
    hash: 'h',
    revision,
    threads: [],
  }
  const vault = {
    doc,
    entries: [] as Entry[],
    online: true,
    flush: vi.fn(async () => {}),
    sync: vi.fn(async () => {}),
    read: vi.fn(async () => vault.doc),
    create: vi.fn(async () => {}),
    thread: vi.fn(async (thread: Thread) => {
      const others = vault.doc.threads.filter((t) => t.id !== thread.id)
      vault.doc = { ...vault.doc, threads: [...others, thread] }
    }),
  }
  const editor = { getText: () => vault.doc.text, apply: vi.fn(() => true) }
  const props = { ...fixture, session, vault, editor: { current: editor }, onError: vi.fn() }
  return { doc, vault, editor, book: new Book(props as unknown as AssistantProps) }
}
const capitalize = {
  done: true,
  reply: 'Done.',
  edits: [{ from: 0, to: 5, expected: 'hello', replacement: 'Hello' }],
}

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

it('keeps the unsent prompt and its passages when another chat is opened', () => {
  const book = new Book(options)
  const prompt = {
    text: 'Shorten @selection:1',
    passages: [{ id: 1, from: 0, to: 3, quote: 'one' }],
  }
  book.prompt('page', prompt)
  book.selectChat('page', 'earlier')
  expect(book.get('page').conversationId).toBe('earlier')
  expect(book.get('page').drafts.prompt).toEqual(prompt)
  book.selectChat('page')
  expect(book.get('page').conversationId).not.toBe('earlier')
  expect(book.get('page').drafts.prompt).toEqual(prompt)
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

describe('a run that is still going', () => {
  it('may change the page after the connection was lost and came back', async () => {
    const { book, doc, editor } = workspace()
    await book.open(doc.id)
    book.prompt(doc.id, { text: 'Capitalize it' })
    vi.mocked(run).mockImplementationOnce(async () => {
      await book.open(doc.id)
      return capitalize
    })
    await book.submit(doc)
    expect(editor.apply).toHaveBeenCalledOnce()
    expect(book.get(doc.id).errors.page).toBe('')
  })

  it('may not change a page that was left, even after coming back to it', async () => {
    const { book, doc, editor } = workspace()
    await book.open(doc.id)
    book.prompt(doc.id, { text: 'Capitalize it' })
    vi.mocked(run).mockImplementationOnce(async () => {
      await book.open('other')
      await book.open(doc.id)
      return capitalize
    })
    await book.submit(doc)
    expect(editor.apply).not.toHaveBeenCalled()
    expect(book.get(doc.id).errors.page).toBe('The original page is no longer open.')
  })
})

it('names the messages of a chat like the server, so that a refresh does not rebuild them', async () => {
  const { book, doc } = workspace()
  await book.open(doc.id)
  book.prompt(doc.id, { text: 'What is this?' })
  vi.mocked(run).mockResolvedValue({ done: true, reply: 'A greeting.' })
  await book.submit(doc)
  const { requestId } = vi.mocked(run).mock.lastCall![0]
  const [{ messages }] = book.get(doc.id).conversations
  expect(messages.map((m) => m.id)).toEqual([`${requestId}-user`, `${requestId}-ai`])
})

describe('Stop', () => {
  it('ends the request at once while the note is still syncing', async () => {
    const { book, doc, vault } = workspace()
    await book.open(doc.id)
    vault.sync.mockReturnValue(new Promise(() => {}))
    book.prompt(doc.id, { text: 'Read this' })
    const sent = book.submit(doc, undefined, { autoIds: ['other'] })
    await vi.waitFor(() => expect(vault.sync).toHaveBeenCalled())
    book.get(doc.id).pending!.controller.abort()
    await sent
    expect(book.get(doc.id)).toMatchObject({ pending: undefined, errors: { page: 'Stopped.' } })
    expect(run).not.toHaveBeenCalled()
  })

  it('ends the changes at once while the vault is still syncing', async () => {
    const { book, doc, vault } = workspace()
    await book.open(doc.id)
    vault.sync.mockReturnValue(new Promise(() => {}))
    vi.mocked(run).mockResolvedValue({
      done: true,
      reply: 'Done.',
      actions: [{ kind: 'create_note', path: 'New.md', text: '' }],
    })
    book.prompt(doc.id, { text: 'Make a note' })
    const sent = book.submit(doc)
    await vi.waitFor(() => expect(vault.sync).toHaveBeenCalled())
    book.get(doc.id).pending!.controller.abort()
    await sent
    expect(book.get(doc.id).errors.page).toBe('Stopped.')
    expect(book.get(doc.id).conversations[0].messages.at(-1)!.text).toBe(
      'Changes skipped. Nothing was applied.',
    )
    expect(vault.create).not.toHaveBeenCalled()
  })

  it('does not lose the reply to a comment whose edit is already in the note', async () => {
    const { book, doc, vault, editor } = workspace()
    await book.open(doc.id)
    const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
    book.input(doc.id, id, 'Capitalize it')
    vi.mocked(run).mockResolvedValue(capitalize)
    editor.apply.mockImplementation(() => {
      book.get(doc.id).pending!.controller.abort()
      return true
    })
    await book.submit(doc, book.get(doc.id).drafts.comments[0])
    expect(vault.doc.threads[0].messages.map((m) => m.text)).toEqual(['Capitalize it', 'Done.'])
    expect(book.get(doc.id).errors[id]).toBe('')
  })
})

it('adds what is typed while the stored drafts load to those drafts', async () => {
  const session = { ...fixture.session, trusted: true, ownerId: 'owner', vaultId: 'slow drafts' }
  const { book, doc } = workspace('one two', 1, session)
  const stored = new Book({ ...book.props })
  await stored.open(doc.id)
  stored.prompt(doc.id, { text: 'Compare the two', model: 'fast' })
  const first = stored.newThread(doc, { from: 0, to: 3, quote: 'one' })
  stored.input(doc.id, first, 'Which one?')

  const opened = book.open(doc.id)
  book.prompt(doc.id, { text: 'and' })
  const second = book.newThread(doc, { from: 4, to: 7, quote: 'two' })
  book.input(doc.id, second, 'Why two?')
  await opened
  const { drafts } = book.get(doc.id)
  expect(drafts.prompt).toMatchObject({ text: 'Compare the two\nand', model: 'fast' })
  expect(drafts.inputs).toEqual({ [first]: { text: 'Which one?' }, [second]: { text: 'Why two?' } })
  expect(drafts.comments.map((t) => t.id)).toEqual([first, second])

  // A later visit finds all of it.
  const later = new Book({ ...book.props })
  await later.open(doc.id)
  expect(later.get(doc.id).drafts).toEqual(drafts)
})

it('sends a comment and a quoted passage after the note was edited above them', async () => {
  const { book, doc, vault } = workspace()
  await book.open(doc.id)
  book.follow(doc)
  const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
  book.input(doc.id, id, 'Capitalize it')
  book.prompt(doc.id, {
    text: 'Explain @selection:1',
    passages: [{ id: 1, from: 6, to: 11, quote: 'world' }],
  })
  vault.doc = { ...doc, text: 'Oh, hello world' }
  book.follow(vault.doc)

  vi.mocked(run).mockResolvedValue({ done: true, reply: 'Fine as it is.' })
  await book.submit(vault.doc, book.get(doc.id).drafts.comments[0])
  expect(vault.doc.threads).toMatchObject([{ id, from: 4, to: 9, quote: 'hello' }])

  // Typing goes on while the assistant answers. The sent prompt still leaves its field.
  vi.mocked(run).mockImplementation(async () => {
    vault.doc = { ...vault.doc, text: 'Oh well, hello world' }
    book.follow(vault.doc)
    return { done: true, reply: 'A planet.' }
  })
  await book.submit(vault.doc)
  expect(vi.mocked(run).mock.lastCall![0].passages).toEqual([{ id: 1, from: 10, to: 15, quote: 'world' }])
  expect(book.get(doc.id).drafts.prompt).toEqual({ text: '' })
})
