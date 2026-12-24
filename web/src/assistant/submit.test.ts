import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reportOutcome, type Entry, type Thread } from '../api'
import { commentOnImage } from './images'
import { run } from './run'
import { note, workspace } from './testing'

vi.mock('./run', () => ({ run: vi.fn() }))
vi.mock('./images', () => ({ commentOnImage: vi.fn() }))
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  reportOutcome: vi.fn(async () => ({})),
}))
beforeEach(() => {
  vi.mocked(run).mockReset()
  vi.mocked(reportOutcome).mockClear()
})

const capitalize = {
  done: true,
  reply: 'Done.',
  edits: [{ from: 0, to: 5, expected: 'hello', replacement: 'Hello' }],
}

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

describe('the changes of an answer', () => {
  it('stay with it, in a chat and in a comment', async () => {
    const { book, doc, vault } = workspace()
    await book.open(doc.id)
    vi.mocked(run).mockResolvedValue(capitalize)
    book.prompt(doc.id, { text: 'Capitalize it' })
    await book.submit(doc)
    const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
    book.input(doc.id, id, 'Capitalize it')
    await book.submit(doc, book.get(doc.id).drafts.comments[0])

    const [asked, replied] = vi.mocked(run).mock.calls.map(([{ requestId }]) => requestId)
    const [{ messages }] = book.get(doc.id).conversations
    expect(messages[1].id).toBe(`${asked}-ai`)
    expect(vault.doc.threads[0].messages[1].id).toBe(`${replied}-ai`)
    const { edits } = capitalize
    expect(book.get(doc.id).edits).toEqual({ [`${asked}-ai`]: edits, [`${replied}-ai`]: edits })
    expect(vi.mocked(reportOutcome).mock.calls.map(([request, outcome]) => [request, outcome])).toEqual([
      [asked, 'applied'],
      [replied, 'applied'],
    ])
  })

  it('are not there when the note had changed, and the request can be sent again', async () => {
    const { book, doc, editor } = workspace()
    await book.open(doc.id)
    vi.mocked(run).mockResolvedValue(capitalize)
    editor.apply.mockReturnValueOnce(false)
    book.prompt(doc.id, { text: 'Capitalize it' })
    await book.submit(doc)
    const { edits, missed, conversationId } = book.get(doc.id)
    expect(edits).toEqual({})
    expect(missed[conversationId!]).toMatchObject({ text: 'Capitalize it' })
    expect(vi.mocked(reportOutcome).mock.lastCall![1]).toBe('skipped')

    book.prompt(doc.id, { text: 'Capitalize it' })
    await book.submit(doc)
    expect(Object.keys(book.get(doc.id).edits)).toHaveLength(1)
    expect(book.get(doc.id).missed[conversationId!]).toBeUndefined()
  })

  it('cannot be compared when only a size changed', async () => {
    const { book, doc, editor } = workspace()
    await book.open(doc.id)
    const edit = { from: 0, to: 5, expected: 'hello', replacement: 'hello', layout: { width: 300 } }
    vi.mocked(run).mockResolvedValue({ done: true, reply: 'Smaller.', edits: [edit] })
    book.prompt(doc.id, { text: 'Make it smaller' })
    await book.submit(doc)
    expect(editor.applyLayout).toHaveBeenCalledOnce()
    expect(book.get(doc.id).edits).toEqual({})
  })
})

it('keeps the summary of a chat that got too long while it was answered', async () => {
  const { book, doc } = workspace()
  await book.open(doc.id)
  const ask = async (text: string) => {
    book.prompt(doc.id, { text })
    await book.submit(doc)
  }
  vi.mocked(run).mockResolvedValueOnce({ done: true, reply: 'First.' })
  await ask('One')
  const [first] = book.get(doc.id).conversations
  vi.mocked(run).mockImplementationOnce(async (_prompt, _signal, watch) => {
    watch!.compacted!({ messageId: first.messages[1].id, summary: 'In short' })
    return { done: true, reply: 'Second.' }
  })
  await ask('Two')
  const [{ messages }] = book.get(doc.id).conversations
  expect(messages.map((m) => m.summary ?? m.text)).toEqual(['One', 'In short', 'Two', 'Second.'])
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
  // The store changes at once. The rendered copy in `vault.doc` stays behind.
  let live = note(quote, { threads: [thread] })
  const { book, vault, editor } = workspace(live, [image])
  vault.read.mockImplementation(async () => live)
  vault.thread.mockImplementation(async (next) => {
    if (live.text.slice(next.from, next.to) !== next.quote) throw new Error('The passage changed.')
    live = { ...live, threads: [next] }
  })
  editor.getText = () => live.text
  editor.apply.mockImplementation((_base, patches, mapped) => {
    const [{ from, to, replacement }] = patches
    const text = live.text.slice(0, from) + replacement + live.text.slice(to)
    live = { ...live, text, threads: [{ ...live.threads[0], status: 'detached' }] }
    mapped!(patches)
    return true
  })
  vi.mocked(commentOnImage).mockImplementationOnce(async () => {
    // The posted comment renders while the assistant works, its edit does not.
    vault.doc = live
    return {
      reply: 'Done.',
      edits: [{ from: 3, to: 10, expected: 'cat.png', replacement: 'cat-drawing.png' }],
    }
  })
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
    expect(book.get(doc.id).errors.page).toBe('The original note is no longer open.')
  })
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

it('leaves an answer unread until the chat shows it, and also a failure', async () => {
  const { book, doc, vault } = workspace()
  await book.open(doc.id)
  const unread = () => book.get(doc.id).unread
  const ask = async () => {
    book.set(doc.id, { unread: false })
    book.prompt(doc.id, { text: 'What is this?' })
    await book.submit(doc)
  }
  vi.mocked(run).mockResolvedValueOnce({ done: true, reply: 'A greeting.' })
  await ask()
  expect(unread()).toBe(true)
  vi.mocked(run).mockRejectedValueOnce(new Error('No answer.'))
  await ask()
  expect(unread()).toBe(true)
  // Whoever stops the assistant knows.
  vi.mocked(run).mockImplementationOnce(async () => {
    book.get(doc.id).pending!.controller.abort()
    throw new Error('Aborted.')
  })
  await ask()
  expect(unread()).toBe(false)
  // The reply to a comment is not in the chat.
  const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
  book.input(doc.id, id, 'What is this?')
  vi.mocked(run).mockResolvedValueOnce({ done: true, reply: 'A greeting.' })
  await book.submit(vault.doc, book.get(doc.id).drafts.comments[0])
  expect(vault.doc.threads[0].messages).toHaveLength(2)
  expect(unread()).toBe(false)
})

it('sends the servers a message mentions, and keeps with the answer what they were asked', async () => {
  const { book, doc } = workspace()
  await book.open(doc.id)
  const calls = [{ server: 'Tracker', tool: 'list_issues', arguments: '{}', status: 'done' as const }]
  vi.mocked(run).mockResolvedValue({ done: true, reply: 'Three.', calls })
  book.prompt(doc.id, { text: 'Ask @Tracker' })
  await book.submit(doc, undefined, { servers: ['Tracker'] })
  expect(vi.mocked(run).mock.lastCall![0].servers).toEqual(['Tracker'])
  expect(book.get(doc.id).conversations[0].messages[1].calls).toEqual(calls)

  book.prompt(doc.id, { text: 'And then?' })
  await book.submit(doc, undefined, { servers: [] })
  expect(vi.mocked(run).mock.lastCall![0].servers).toBeUndefined()
})
