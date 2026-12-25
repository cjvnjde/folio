import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  claimChanges,
  getConversations,
  getRuns,
  reportOutcome,
  stopRun,
  type Entry,
  type RunInfo,
  type Thread,
} from '../api'
import { commentOnImage } from './images'
import { follow, left, run } from './run'
import { chatEnd } from './pageState'
import { note, workspace } from './testing'
import { shownChat } from './versions'

vi.mock('./run', async (original) => ({
  ...(await original<typeof import('./run')>()),
  run: vi.fn(),
  follow: vi.fn(),
}))
vi.mock('./images', () => ({ commentOnImage: vi.fn() }))
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  getRuns: vi.fn(async () => []),
  stopRun: vi.fn(async () => {}),
  claimChanges: vi.fn(async () => ({ taken: true })),
  reportOutcome: vi.fn(async () => ({})),
}))
beforeEach(() => {
  vi.mocked(run).mockReset()
  vi.mocked(follow).mockReset()
  vi.mocked(claimChanges).mockClear()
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

    await vi.waitFor(() => expect(reportOutcome).toHaveBeenCalledTimes(2))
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

  it('leaves its changes to the server when the page was left, even after coming back to it', async () => {
    const { book, doc, editor, vault } = workspace()
    await book.open(doc.id)
    book.prompt(doc.id, { text: 'Capitalize it' })
    vi.mocked(run).mockImplementationOnce(async () => {
      await book.open('other')
      await book.open(doc.id)
      return capitalize
    })
    vi.mocked(claimChanges).mockResolvedValueOnce({ outcome: 'applied' })
    await book.submit(doc)
    expect(vi.mocked(claimChanges).mock.lastCall![1]).toEqual({})
    expect(editor.apply).not.toHaveBeenCalled()
    expect(vault.sync).toHaveBeenCalled()
    expect(reportOutcome).not.toHaveBeenCalled()
    const { errors, conversations, edits } = book.get(doc.id)
    expect(errors.page).toBe('')
    expect(conversations[0].messages[1].text).toBe('Done.')
    expect(Object.values(edits)).toEqual([capitalize.edits])
  })

  it('says why the server could not make its changes', async () => {
    const { book, doc } = workspace()
    await book.open(doc.id)
    book.prompt(doc.id, { text: 'Capitalize it' })
    vi.mocked(run).mockResolvedValue(capitalize)
    vi.mocked(claimChanges).mockResolvedValueOnce({ outcome: 'skipped', error: 'Page.md is gone.' })
    await book.submit(doc)
    expect(book.get(doc.id).errors.page).toBe('Page.md is gone.')
    expect(book.get(doc.id).conversations[0].messages[1].text).toBe('Changes skipped. Nothing was applied.')
  })

  it('makes no change when nobody can say who has it', async () => {
    vi.useFakeTimers()
    const { book, doc, editor } = workspace()
    await book.open(doc.id)
    book.prompt(doc.id, { text: 'Capitalize it' })
    vi.mocked(run).mockResolvedValue(capitalize)
    vi.mocked(claimChanges).mockRejectedValue(new TypeError('Offline.'))
    const sent = book.submit(doc)
    await vi.advanceTimersByTimeAsync(5000)
    await sent
    vi.useRealTimers()
    const names = vi.mocked(claimChanges).mock.calls.map(([, { by }]) => by)
    expect(names).toHaveLength(3)
    expect(new Set(names).size).toBe(1)
    expect(editor.apply).not.toHaveBeenCalled()
    expect(book.get(doc.id).errors.page).toBe('The connection was lost. The server saves the changes.')
    vi.mocked(claimChanges).mockReset().mockResolvedValue({ taken: true })
  })

  it('comes with the history when it ended while the page was cut off', async () => {
    const { book, doc, vault } = workspace()
    await book.open(doc.id)
    book.prompt(doc.id, { text: 'What is this?' })
    vi.mocked(run).mockResolvedValue(undefined)
    vi.mocked(getConversations).mockClear()
    await book.submit(doc)
    expect(vault.sync).toHaveBeenCalled()
    expect(getConversations).toHaveBeenCalledOnce()
    expect(book.get(doc.id)).toMatchObject({
      pending: undefined,
      errors: { page: '' },
      drafts: { prompt: { text: '' } },
    })
  })

  it('goes on without a page that is closed', async () => {
    const { book, doc } = workspace()
    const disconnect = book.connect()
    await book.open(doc.id)
    book.prompt(doc.id, { text: 'What is this?' })
    let reason: unknown
    vi.mocked(run).mockImplementationOnce(
      (_, signal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject((reason = signal.reason)))
        }),
    )
    const sent = book.submit(doc)
    await vi.waitFor(() => expect(run).toHaveBeenCalled())
    disconnect()
    await sent
    expect(reason).toBe(left)
  })
})

describe('a run that this page did not start', () => {
  const info: RunInfo = {
    id: 'r',
    documentId: 'page',
    conversationId: 'c',
    prompt: 'Capitalize it',
    at: '2026-12-25T10:00:00Z',
  }

  it('shows how far it is, and what the server saved in the end', async () => {
    const { book, doc, editor, vault } = workspace()
    vi.mocked(getRuns).mockResolvedValueOnce([{ ...info, id: 'x', documentId: 'other' }, info])
    let end = () => {}
    vi.mocked(follow).mockImplementationOnce(async (_id, _signal, watch) => {
      watch!.update!({ stream: 'So far', progress: '' })
      await new Promise<void>((resolve) => (end = resolve))
      return capitalize
    })
    book.prompt(doc.id, { text: 'Capitalize it' })
    await book.open(doc.id)
    expect(book.get(doc.id)).toMatchObject({
      conversationId: 'c',
      pending: { stream: 'So far', user: { id: 'r-user', text: 'Capitalize it' } },
    })
    const answered = [{ id: 'c', messages: [] }]
    vi.mocked(getConversations).mockResolvedValueOnce(answered)
    end()
    await vi.waitFor(() => expect(book.get(doc.id).conversations).toEqual(answered))
    expect(claimChanges).toHaveBeenCalledWith('r', { watching: true }, expect.anything())
    expect(editor.apply).not.toHaveBeenCalled()
    expect(vault.sync).toHaveBeenCalled()
    expect(book.get(doc.id).pending).toBeUndefined()
    expect(book.get(doc.id).drafts.prompt.text).toBe('')
  })

  it('shows once why it failed, with the message to send again', async () => {
    const { book, doc } = workspace()
    vi.mocked(getRuns).mockResolvedValueOnce([{ ...info, error: 'Too long.' }])
    await book.open(doc.id)
    expect(book.get(doc.id)).toMatchObject({
      conversationId: 'c',
      errors: { page: 'Too long.' },
      drafts: { prompt: { text: 'Capitalize it' } },
    })
    expect(vi.mocked(stopRun).mock.lastCall![0]).toBe('r')
    expect(follow).not.toHaveBeenCalled()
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
  const server = { server: 'Tracker', tool: 'list_issues', arguments: '{}', status: 'done' as const }
  const activity = [{ kind: 'server' as const, text: 'Used', server }]
  vi.mocked(run).mockResolvedValue({ done: true, reply: 'Three.', activity })
  book.prompt(doc.id, { text: 'Ask @Tracker' })
  await book.submit(doc, undefined, { servers: ['Tracker'] })
  expect(vi.mocked(run).mock.lastCall![0].servers).toEqual(['Tracker'])
  expect(book.get(doc.id).conversations[0].messages[1].activity).toEqual(activity)

  book.prompt(doc.id, { text: 'And then?' })
  await book.submit(doc, undefined, { servers: [] })
  expect(vi.mocked(run).mock.lastCall![0].servers).toBeUndefined()
})

describe('a message that is sent again', () => {
  const chat = async () => {
    const all = workspace()
    const { book, doc } = all
    await book.open(doc.id)
    for (const text of ['One', 'Two']) {
      vi.mocked(run).mockResolvedValueOnce({ done: true, reply: `${text}!` })
      book.prompt(doc.id, { text })
      await book.submit(doc)
    }
    const { conversations, conversationId } = book.get(doc.id)
    const texts = () => {
      const page = book.get(doc.id)
      return shownChat(page.conversations[0], chatEnd(page)).messages.map((m) => m.text)
    }
    return { ...all, texts, conversationId: conversationId!, messages: conversations[0].messages }
  }

  it('is another version, and the chat goes on from the one that shows', async () => {
    const { book, doc, messages, texts, conversationId } = await chat()
    book.prompt(doc.id, { text: 'Not sent yet' })
    const again = { id: messages[2].id, text: '2', after: messages[1].id }
    vi.mocked(run).mockImplementationOnce(async () => {
      expect(texts()).toEqual(['One', 'One!'])
      return { done: true, reply: '2!' }
    })
    await book.submit(doc, undefined, { again })
    const request = (id: string) => id.replace(/-(ai|user)$/, '')
    expect(vi.mocked(run).mock.lastCall![0]).toMatchObject({ prompt: '2', after: request(messages[1].id) })
    expect(texts()).toEqual(['One', 'One!', '2', '2!'])
    expect(book.get(doc.id).drafts.prompt.text).toBe('Not sent yet')

    book.showVersion(doc.id, conversationId, messages[2].id)
    expect(texts()).toEqual(['One', 'One!', 'Two', 'Two!'])
    vi.mocked(run).mockResolvedValueOnce({ done: true, reply: 'Three!' })
    book.prompt(doc.id, { text: 'Three' })
    await book.submit(doc)
    expect(vi.mocked(run).mock.lastCall![0].after).toBe(request(messages[3].id))
    expect(texts()).toEqual(['One', 'One!', 'Two', 'Two!', 'Three', 'Three!'])
  })

  it('keeps its new text when it fails, and finds a passage that moved', async () => {
    const { book, doc, vault, messages, texts } = await chat()
    vault.doc = { ...doc, text: 'Oh, hello world' }
    vi.mocked(run).mockRejectedValueOnce(new Error('No answer.'))
    const text = 'Explain @selection:1'
    const passages = [{ id: 1, from: 0, to: 5, quote: 'hello' }]
    await book.submit(vault.doc, undefined, { again: { id: messages[0].id, text, passages, after: '' } })
    expect(vi.mocked(run).mock.lastCall![0]).toMatchObject({
      after: '',
      passages: [{ id: 1, from: 4, to: 9, quote: 'hello' }],
    })
    expect(book.get(doc.id)).toMatchObject({
      errors: { page: 'No answer.' },
      editing: { id: messages[0].id, text },
    })
    expect(texts()).toEqual(['One', 'One!', 'Two', 'Two!'])
  })
})
