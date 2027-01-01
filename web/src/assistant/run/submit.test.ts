import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addToRun,
  ApiError,
  claimChanges,
  continueRun,
  getConversations,
  getRuns,
  reportOutcome,
  type ChatMessage,
  type Conversation,
  type Entry,
  type Passage,
  type RunEvent,
  type RunInfo,
  type Thread,
} from '../../api'
import type { Book } from './book'
import { drawOn } from './images'
import { openFileNow } from '../../editor/parts/fullView'
import { RecentEditors } from '../../editor/recent'
import { left } from '../../lib/left'
import { follow, run, RunError } from './run'
import { chatEnd, chatPending, conversation, waiting, type PageState } from '../state/pageState'
import { file, note, workspace } from '../testing'
import { shownChat } from '../state/versions'

vi.mock('./run', async (original) => ({
  ...(await original<typeof import('./run')>()),
  run: vi.fn(),
  follow: vi.fn(),
}))
vi.mock('../../editor/parts/fullView', async (original) => ({
  ...(await original<typeof import('../../editor/parts/fullView')>()),
  openFileNow: vi.fn(),
}))
vi.mock('./images', () => ({
  drawOn: vi.fn(),
  savedMarks: vi.fn(async () => [{ id: 1, kind: 'line' }]),
  warmUp: vi.fn(async () => {}),
}))
vi.mock('../../api', async (original) => ({
  ...(await original<typeof import('../../api')>()),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  getCommentActivity: vi.fn(async () => ({})),
  getRuns: vi.fn(async () => []),
  continueRun: vi.fn(async () => ({ id: 'r' })),
  claimChanges: vi.fn(async () => ({ taken: true })),
  reportOutcome: vi.fn(async () => ({})),
  addToRun: vi.fn(async () => {}),
}))
beforeEach(() => {
  vi.mocked(run).mockReset()
  vi.mocked(follow).mockReset()
  vi.mocked(claimChanges).mockClear()
  vi.mocked(reportOutcome).mockClear()
})

/** How often a message showed in the open chat after each change of its page. */
function timesShown(book: Book, id: string, text: string) {
  const times = new Set<number>()
  book.subscribe(() => {
    const page = book.get(id)
    const chat = conversation(page)
    const messages = chat ? shownChat(chat, chatEnd(page)).messages : []
    const all = [...messages, chatPending(page)?.user]
    times.add(all.filter((message) => message?.text === text).length)
  })
  return times
}
const turn = (request: string, question: string, answer: string): ChatMessage[] => {
  const at = '2026-12-26T10:00:00Z'
  return [
    { id: `${request}-user`, author: 'user', text: question, at },
    { id: `${request}-ai`, author: 'ai', text: answer, at },
  ]
}

const chatError = ({ errors, conversationId }: PageState) => errors[conversationId!]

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
    text: 'Explain @quote:1',
    passages: [{ id: 1, from: 6, to: 11, quote: 'world' }],
  })
  vault.doc = { ...doc, text: 'Oh, hello world' }
  book.follow(vault.doc)

  vi.mocked(run).mockResolvedValue({ done: true, reply: 'Fine as it is.' })
  await book.comment(doc.id, { thread: book.get(doc.id).drafts.comments[0] })
  expect(vault.doc.threads).toMatchObject([{ id, from: 4, to: 9, quote: 'hello' }])

  // Typing goes on while the assistant answers. The sent prompt still leaves its field.
  vi.mocked(run).mockImplementation(async () => {
    vault.doc = { ...vault.doc, text: 'Oh well, hello world' }
    book.follow(vault.doc)
    return { done: true, reply: 'A planet.' }
  })
  await book.send(doc.id)
  expect(vi.mocked(run).mock.lastCall![0].passages).toEqual([{ id: 1, from: 10, to: 15, quote: 'world' }])
  expect(book.get(doc.id).drafts.prompt).toEqual({ text: '' })
})

it('tells which file is open and what is quoted from it, and may still change the whole note', async () => {
  const { book, doc, editor } = workspace()
  await book.open(doc.id)
  const words = { id: 1, from: 0, to: 0, quote: 'from a paper', file: 'paper', page: 2 }
  book.prompt(doc.id, { text: 'Add @quote:1', passages: [words] })
  vi.mocked(openFileNow).mockReturnValue({ id: 'paper', page: 2 })
  vi.mocked(run).mockResolvedValue(capitalize)
  await book.send(doc.id)
  vi.mocked(openFileNow).mockReset()
  expect(vi.mocked(run).mock.lastCall![0]).toMatchObject({
    open: { id: 'paper', page: 2 },
    passages: [words],
  })
  expect(editor.apply).toHaveBeenCalled()
  book.prompt(doc.id, { text: 'And now?' })
  await book.send(doc.id)
  expect(vi.mocked(run).mock.lastCall![0].open).toBeUndefined()
})

it('names the messages of a chat like the server, so that a refresh does not rebuild them', async () => {
  const { book, doc } = workspace()
  await book.open(doc.id)
  book.prompt(doc.id, { text: 'What is this?' })
  vi.mocked(run).mockResolvedValue({ done: true, reply: 'A greeting.' })
  await book.send(doc.id)
  const { requestId } = vi.mocked(run).mock.lastCall![0]
  const [{ messages }] = book.get(doc.id).conversations
  expect(messages.map((m) => m.id)).toEqual([`${requestId}-user`, `${requestId}-ai`])
})

describe('the changes of an answer', () => {
  it('are confirmed while the first message of a chat shows only once', async () => {
    const { book, doc } = workspace()
    await book.open(doc.id)
    book.prompt(doc.id, { text: 'Capitalize it' })
    let times = new Set<number>()
    vi.mocked(run).mockImplementation(async () => {
      times = timesShown(book, doc.id, 'Capitalize it')
      return capitalize
    })
    await book.send(doc.id)
    expect(reportOutcome).toHaveBeenCalled()
    expect(times).toEqual(new Set([1]))
  })

  it('stay with it, in a chat and in a comment', async () => {
    const { book, doc, vault } = workspace()
    await book.open(doc.id)
    const changes = [{ before: 'hello', after: 'Hello' }]
    const activity = [{ kind: 'write' as const, text: 'Edited', path: 'Page.md', changes }]
    vi.mocked(run).mockResolvedValue({ ...capitalize, activity, cost: [] })
    book.prompt(doc.id, { text: 'Capitalize it' })
    await book.send(doc.id)
    const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
    book.input(doc.id, id, 'Capitalize it')
    await book.comment(doc.id, { thread: book.get(doc.id).drafts.comments[0] })

    await vi.waitFor(() => expect(reportOutcome).toHaveBeenCalledTimes(2))
    const [asked, replied] = vi.mocked(run).mock.calls.map(([{ requestId }]) => requestId)
    const [{ messages }] = book.get(doc.id).conversations
    expect(messages[1]).toMatchObject({ id: `${asked}-ai`, activity })
    // Everything else about it stays out of the vault, or the server refuses the comment.
    expect(vault.doc.threads[0].messages[1]).toEqual({
      id: `${replied}-ai`,
      author: 'ai',
      text: 'Done.',
      at: expect.any(String),
    })
    const { edits } = capitalize
    expect(book.get(doc.id).edits).toEqual({ [`${replied}-ai`]: edits })
    expect(book.get(doc.id).did).toEqual({ [`${replied}-ai`]: activity })
    expect(vi.mocked(reportOutcome).mock.calls.map(([request, outcome]) => [request, outcome])).toEqual([
      [asked, 'applied'],
      [replied, 'applied'],
    ])
  })

  it('are not there when the note had changed, and the request can be sent again', async () => {
    const { book, doc, editor } = workspace()
    await book.open(doc.id)
    const changes = [{ before: 'hello', after: 'Hello' }]
    const wrote = { kind: 'write' as const, text: 'Edited', path: 'Page.md' }
    vi.mocked(run).mockResolvedValue({ ...capitalize, activity: [{ ...wrote, changes }] })
    editor.apply.mockReturnValueOnce(false)
    book.prompt(doc.id, { text: 'Capitalize it' })
    await book.send(doc.id)
    const { missed, conversationId } = book.get(doc.id)
    const listed = () => book.get(doc.id).conversations[0].messages.at(-1)!.activity
    expect(listed()).toEqual([wrote])
    expect(missed[conversationId!]).toMatchObject({ text: 'Capitalize it' })
    expect(vi.mocked(reportOutcome).mock.lastCall![1]).toBe('skipped')

    book.prompt(doc.id, { text: 'Capitalize it' })
    await book.send(doc.id)
    expect(listed()).toEqual([{ ...wrote, changes }])
    expect(book.get(doc.id).missed[conversationId!]).toBeUndefined()
  })

  it('are told to the server also when the comment of the answer is gone', async () => {
    const { book, doc, editor, vault } = workspace()
    await book.open(doc.id)
    editor.apply.mockImplementation(() => {
      vault.doc = { ...vault.doc, threads: [] }
      return true
    })
    vi.mocked(run).mockResolvedValue(capitalize)
    const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
    book.input(doc.id, id, 'Capitalize it')
    await book.comment(doc.id, { thread: book.get(doc.id).drafts.comments[0] })
    await vi.waitFor(() => expect(reportOutcome).toHaveBeenCalled())
    expect(vi.mocked(reportOutcome).mock.lastCall![1]).toBe('applied')
    expect(book.get(doc.id).errors[id]).toBe('The original thread is unavailable.')
  })

  it('cannot be compared when only a size changed', async () => {
    const { book, doc, editor } = workspace()
    await book.open(doc.id)
    const edit = { from: 0, to: 5, expected: 'hello', replacement: 'hello', layout: { width: 300 } }
    vi.mocked(run).mockResolvedValue({ done: true, reply: 'Smaller.', edits: [edit] })
    const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
    book.input(doc.id, id, 'Make it smaller')
    await book.comment(doc.id, { thread: book.get(doc.id).drafts.comments[0] })
    await vi.waitFor(() => expect(reportOutcome).toHaveBeenCalled())
    expect(editor.applyLayout).toHaveBeenCalledOnce()
    expect(book.get(doc.id).edits).toEqual({})
  })

  it('go together with a size, whose place is in the new text', async () => {
    const { book, doc, editor, vault } = workspace()
    await book.open(doc.id)
    const { edits } = capitalize
    const longer = { ...edits[0], replacement: 'Hello there' }
    const size = { from: 12, to: 17, expected: 'world', replacement: 'world', layout: { width: 300 } }
    const wanted = { from: 12, to: 17, quote: 'world', layout: { width: 300 } }
    vi.mocked(run).mockResolvedValue({ ...capitalize, edits: [longer, size] })
    const ask = async (passages?: Passage[]) => {
      book.prompt(doc.id, { text: 'Change both', passages })
      await book.send(doc.id)
    }
    await ask()
    expect(editor.apply).toHaveBeenCalledOnce()
    expect(editor.apply.mock.lastCall![1]).toMatchObject([{ from: 0, to: 5, replacement: 'Hello there' }])
    expect(editor.apply.mock.lastCall![2]).toEqual([wanted])
    expect(editor.applyLayout).not.toHaveBeenCalled()
    expect(vi.mocked(reportOutcome).mock.lastCall![1]).toBe('applied')

    // Nothing changes outside of the passages that were sent, wherever the edits move them.
    await ask([{ id: 1, from: 0, to: 11, quote: 'hello world' }])
    expect(editor.apply).toHaveBeenCalledTimes(2)
    await ask([{ id: 1, from: 0, to: 5, quote: 'hello' }])
    expect(editor.apply).toHaveBeenCalledTimes(2)
    expect(chatError(book.get(doc.id))).toContain('does not match')

    // The words above a comment changed while the assistant worked.
    const id = book.newThread(doc, { from: 0, to: 11, quote: 'hello world' })
    book.input(doc.id, id, 'Change both')
    vi.mocked(run).mockImplementationOnce(async () => {
      const threads = vault.doc.threads.map((t) => ({ ...t, from: 4, to: 15 }))
      vault.doc = { ...vault.doc, text: 'Oh, hello world', threads }
      return { ...capitalize, edits: [longer, size] }
    })
    await book.comment(doc.id, { thread: book.get(doc.id).drafts.comments[0] })
    expect(editor.apply.mock.lastCall![1]).toMatchObject([{ from: 4, to: 9 }])
    expect(editor.apply.mock.lastCall![2]).toEqual([{ ...wanted, from: 16, to: 21 }])
  })

  it('are there without a size that does not fit, and the owner hears about it', async () => {
    const { book, doc, editor } = workspace()
    await book.open(doc.id)
    const size = { from: 6, to: 11, expected: 'world', replacement: 'world', layout: { width: 300 } }
    vi.mocked(run).mockResolvedValue({ ...capitalize, edits: [...capitalize.edits, size] })
    editor.apply.mockImplementationOnce(() => {
      throw new Error('The new size does not fit this block.')
    })
    book.prompt(doc.id, { text: 'Change both' })
    await book.send(doc.id)
    expect(editor.apply.mock.calls.map(([, patches, sizes]) => [patches.length, sizes!.length])).toEqual([
      [1, 1],
      [1, 0],
    ])
    expect(chatError(book.get(doc.id))).toBe('The new size does not fit this block.')
    expect(vi.mocked(reportOutcome).mock.lastCall![1]).toBe('partial')
  })
})

it('keeps the summary of a chat that got too long while it was answered', async () => {
  const { book, doc } = workspace()
  await book.open(doc.id)
  const ask = async (text: string) => {
    book.prompt(doc.id, { text })
    await book.send(doc.id)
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
  editor.apply.mockImplementation((_base, patches, _sizes, mapped) => {
    const [{ from, to, replacement }] = patches
    const text = live.text.slice(0, from) + replacement + live.text.slice(to)
    live = { ...live, text, threads: [{ ...live.threads[0], status: 'detached' }] }
    mapped!(patches)
    return true
  })
  const draw = { marks: [] }
  vi.mocked(run).mockImplementationOnce(async () => {
    // The posted comment renders while the assistant works, its edit does not.
    vault.doc = live
    const whole = { from: 0, to: 12, expected: quote, replacement: quote }
    return {
      reply: 'Done.',
      edits: [
        { ...whole, draw },
        { ...whole, layout: { width: 300 } },
      ],
    }
  })
  vi.mocked(drawOn).mockResolvedValueOnce({
    edit: { from: 3, to: 10, expected: 'cat.png', replacement: 'cat-drawing.png' },
    links: '[Original image](cat.png)',
  })
  book.input('page', 'a', 'Underline the title')
  await book.comment(live.id, { thread, image })
  expect(book.get('page').errors.a).toBe('')
  expect(live.text).toBe('![[cat-drawing.png]]')
  expect(editor.apply.mock.lastCall![2]).toEqual([
    { from: 0, to: 20, quote: '![[cat-drawing.png]]', layout: { width: 300 } },
  ])
  expect(live.threads[0]).toMatchObject({ quote: '![[cat-drawing.png]]', status: 'open' })
  expect(live.threads[0].messages.map((m) => m.text)).toEqual([
    'Underline the title',
    'Done.\n\n[Original image](cat.png)',
  ])
  expect(vi.mocked(run).mock.lastCall![0]).toMatchObject({
    threadId: 'a',
    picture: { id: 'pic', hash: 'one', marks: [{ id: 1 }] },
  })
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
    await book.send(doc.id)
    expect(editor.apply).toHaveBeenCalledOnce()
    expect(chatError(book.get(doc.id))).toBe('')
  })

  it('leaves its changes to the server when the page was left, even after coming back to it', async () => {
    const { book, doc, editor, vault } = workspace()
    await book.open(doc.id)
    book.prompt(doc.id, { text: 'Capitalize it' })
    const changes = [{ before: 'hello', after: 'Hello' }]
    const activity = [{ kind: 'write' as const, text: 'Edited', path: 'Page.md', changes }]
    vi.mocked(run).mockImplementationOnce(async () => {
      await book.open('other')
      await book.open(doc.id)
      return { ...capitalize, activity }
    })
    vi.mocked(claimChanges).mockResolvedValueOnce({ outcome: 'applied' })
    // Coming back also asks for the history, once the answer is there.
    vi.mocked(getConversations).mockReturnValueOnce(new Promise(() => {}))
    await book.send(doc.id)
    expect(vi.mocked(claimChanges).mock.lastCall![1]).toEqual({})
    expect(editor.apply).not.toHaveBeenCalled()
    expect(vault.sync).toHaveBeenCalled()
    expect(reportOutcome).not.toHaveBeenCalled()
    const { conversations } = book.get(doc.id)
    expect(chatError(book.get(doc.id))).toBe('')
    expect(conversations[0].messages[1]).toMatchObject({ text: 'Done.', activity })
  })

  it('says why the server could not make its changes', async () => {
    const { book, doc } = workspace()
    await book.open(doc.id)
    book.prompt(doc.id, { text: 'Capitalize it' })
    vi.mocked(run).mockResolvedValue(capitalize)
    vi.mocked(claimChanges).mockResolvedValueOnce({ outcome: 'skipped', error: 'Page.md is gone.' })
    await book.send(doc.id)
    expect(chatError(book.get(doc.id))).toBe('Page.md is gone.')
    expect(book.get(doc.id).conversations[0].messages[1].text).toBe('Changes skipped. Nothing was applied.')
  })

  it('says it too when the server had sent the message itself', async () => {
    const { book, doc } = workspace()
    await book.open(doc.id)
    book.prompt(doc.id, { text: 'Capitalize it' })
    vi.mocked(run).mockImplementationOnce(async (_request, _signal, watch) => {
      watch!.unmade!('Page.md is gone.')
      return undefined
    })
    await book.send(doc.id)
    expect(chatError(book.get(doc.id))).toBe('Page.md is gone.')
    expect(book.get(doc.id).paused).toBe(true)
  })

  it('stays in the chat when nobody can say what became of its changes', async () => {
    const { book, doc, editor } = workspace()
    await book.open(doc.id)
    vi.mocked(run).mockResolvedValue(capitalize)
    vi.mocked(getConversations).mockImplementationOnce(async () => [
      {
        id: book.get(doc.id).conversationId!,
        messages: turn(vi.mocked(run).mock.lastCall![0].requestId, 'Capitalize it', 'Done.'),
      },
    ])
    vi.mocked(claimChanges).mockRejectedValueOnce(new ApiError('The history is not available.', 500))
    book.prompt(doc.id, { text: 'Capitalize it' })
    await book.send(doc.id)
    expect(editor.apply).not.toHaveBeenCalled()
    expect(chatError(book.get(doc.id))).toBe('The history is not available.')
    expect(book.get(doc.id).conversations[0]?.messages.map((m) => m.text)).toEqual(['Capitalize it', 'Done.'])
  })

  it('waits until somebody can say who makes them', async () => {
    vi.useFakeTimers()
    const { book, doc, editor } = workspace()
    await book.open(doc.id)
    book.prompt(doc.id, { text: 'Capitalize it' })
    vi.mocked(run).mockResolvedValue(capitalize)
    vi.mocked(claimChanges).mockRejectedValue(new TypeError('Offline.'))
    const sent = book.send(doc.id)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(editor.apply).not.toHaveBeenCalled()
    expect(book.get(doc.id).pending!.progress).toBe('Waiting for the connection…')
    // The server gave them to this page the first time, and that answer got lost.
    vi.mocked(claimChanges).mockReset().mockResolvedValue({ taken: true })
    await vi.advanceTimersByTimeAsync(15_000)
    await sent
    vi.useRealTimers()
    expect(editor.apply).toHaveBeenCalledOnce()
    expect(chatError(book.get(doc.id))).toBe('')
  })

  it('do not show as made while the server could not save them', async () => {
    const { book, doc } = workspace()
    await book.open(doc.id)
    book.prompt(doc.id, { text: 'Capitalize it' })
    const changes = [{ before: 'hello', after: 'Hello' }]
    const wrote = { kind: 'write' as const, text: 'Edited', path: 'Page.md' }
    vi.mocked(run).mockResolvedValue({ ...capitalize, activity: [{ ...wrote, changes }] })
    const error = 'Page.md could not be saved.'
    vi.mocked(claimChanges).mockResolvedValueOnce({ outcome: 'pending', error } as never)
    await book.send(doc.id)
    expect(chatError(book.get(doc.id))).toBe(error)
    expect(book.get(doc.id).conversations[0].messages[1].activity).toEqual([wrote])
  })

  it('comes with the history when it ended while the page was cut off', async () => {
    const { book, doc, vault } = workspace()
    await book.open(doc.id)
    book.prompt(doc.id, { text: 'What is this?' })
    let times = new Set<number>()
    vi.mocked(run).mockImplementation(async () => {
      times = timesShown(book, doc.id, 'What is this?')
      return undefined
    })
    vi.mocked(getConversations).mockClear()
    vi.mocked(getConversations).mockImplementationOnce(async () => [
      {
        id: book.get(doc.id).conversationId!,
        messages: turn(vi.mocked(run).mock.lastCall![0].requestId, 'What is this?', 'A greeting.'),
      },
    ])
    await book.send(doc.id)
    expect(times).toEqual(new Set([1]))
    expect(vault.sync).toHaveBeenCalled()
    expect(getConversations).toHaveBeenCalledOnce()
    expect(book.get(doc.id)).toMatchObject({ pending: undefined, drafts: { prompt: { text: '' } } })
    expect(chatError(book.get(doc.id))).toBe('')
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
    const sent = book.send(doc.id)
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
    const open = { id: 'paper', page: 2 }
    vi.mocked(getRuns).mockResolvedValueOnce([
      { ...info, id: 'x', documentId: 'other' },
      { ...info, open },
    ])
    let end = () => {}
    vi.mocked(follow).mockImplementationOnce(async (_id, _signal, watch) => {
      watch!.update!({ stream: 'So far', progress: '' })
      await new Promise<void>((resolve) => (end = resolve))
      return capitalize
    })
    // The page was closed before it knew that the server has the message.
    const queue = [{ id: 'r', conversationId: 'c', text: 'Capitalize it' }]
    book.set(doc.id, { drafts: { ...book.get(doc.id).drafts, queue } })
    await book.open(doc.id)
    expect(book.get(doc.id).drafts.queue).toEqual([])
    expect(book.get(doc.id)).toMatchObject({
      conversationId: 'c',
      pending: { stream: 'So far', user: { id: 'r-user', text: 'Capitalize it' }, open: 'paper' },
    })
    const answered = [{ id: 'c', messages: [] }]
    vi.mocked(getConversations).mockResolvedValueOnce(answered)
    end()
    await vi.waitFor(() => expect(book.get(doc.id).conversations).toEqual(answered))
    expect(claimChanges).toHaveBeenCalledWith('r', { watching: true }, expect.anything())
    expect(editor.apply).not.toHaveBeenCalled()
    expect(vault.sync).toHaveBeenCalled()
    expect(book.get(doc.id).pending).toBeUndefined()
  })

  it('keeps its message in the chat until the history has it', async () => {
    const { book, doc } = workspace()
    vi.mocked(getRuns).mockResolvedValueOnce([info])
    let end = () => {}
    vi.mocked(follow).mockImplementationOnce(() => new Promise((resolve) => (end = () => resolve(undefined))))
    await book.open(doc.id)
    const times = timesShown(book, doc.id, info.prompt)
    let answer = (_: Conversation[]) => {}
    vi.mocked(getConversations).mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    vi.mocked(getConversations).mockClear()
    end()
    await vi.waitFor(() => expect(getConversations).toHaveBeenCalled())
    book.prompt(doc.id, { text: 'And then?' })
    answer([{ id: 'c', messages: turn('r', info.prompt, 'Done.') }])
    await vi.waitFor(() => expect(book.get(doc.id).pending).toBeUndefined())
    expect(times).toEqual(new Set([1]))
    expect(book.get(doc.id).unread).toEqual(['c'])
  })

  it('is over also when the history does not come', async () => {
    const { book, doc } = workspace()
    vi.mocked(getRuns).mockResolvedValueOnce([info])
    vi.mocked(follow).mockResolvedValueOnce(undefined)
    vi.mocked(getConversations).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('Offline.'))
    await book.open(doc.id)
    await vi.waitFor(() => expect(book.get(doc.id).historyError).toBe('Offline.'))
    await vi.waitFor(() => expect(book.get(doc.id).pending).toBeUndefined())
  })

  it('says why the server could not make its changes, before the next message goes out', async () => {
    const { book, doc } = workspace()
    vi.mocked(getRuns).mockResolvedValueOnce([info])
    vi.mocked(follow).mockResolvedValueOnce(capitalize)
    vi.mocked(claimChanges).mockResolvedValueOnce({ outcome: 'skipped', error: 'Page.md is gone.' })
    const queue = [{ id: 'next', conversationId: 'c', text: 'And this' }]
    book.set(doc.id, { drafts: { ...book.get(doc.id).drafts, queue } })
    await book.open(doc.id)
    await vi.waitFor(() => expect(book.get(doc.id).pending).toBeUndefined())
    expect(book.get(doc.id)).toMatchObject({
      errors: { c: 'Page.md is gone.' },
      paused: true,
      drafts: { queue },
    })
    expect(run).not.toHaveBeenCalled()
  })

  it('shows why it failed, and goes on from there', async () => {
    const { book, doc } = workspace()
    const failed = { ...info, error: 'Too long.' }
    vi.mocked(getRuns).mockResolvedValue([failed])
    await book.open(doc.id)
    expect(book.get(doc.id)).toMatchObject({
      conversationId: 'c',
      failed: [failed],
      drafts: { prompt: { text: 'Capitalize it' } },
    })
    expect(follow).not.toHaveBeenCalled()
    // Another chat stays open, and a text that was deleted stays away.
    book.selectChat(doc.id, 'other')
    book.prompt(doc.id, { text: '' })
    await book.refresh(doc.id)
    expect(book.get(doc.id)).toMatchObject({ conversationId: 'other', drafts: { prompt: { text: '' } } })

    book.selectChat(doc.id, 'c')
    book.prompt(doc.id, { text: 'Capitalize it' })
    vi.mocked(continueRun).mockRejectedValueOnce(new Error('Offline.'))
    await book.goOn(doc.id, failed)
    expect(book.get(doc.id)).toMatchObject({ failed: [failed], errors: { c: 'Offline.' } })

    vi.mocked(getRuns).mockResolvedValue([])
    vi.mocked(follow).mockResolvedValueOnce(capitalize)
    await book.goOn(doc.id, failed)
    expect(vi.mocked(continueRun).mock.lastCall![0]).toBe('r')
    expect(vi.mocked(follow).mock.lastCall![0]).toBe('r')
    expect(book.get(doc.id)).toMatchObject({
      failed: [],
      errors: { c: '' },
      drafts: { prompt: { text: '' } },
    })
  })

  it('does not hide a chat that is newer than its failure', async () => {
    const { book, doc } = workspace()
    const answer = { id: 'a', author: 'ai', text: 'Yes.', at: '2026-12-26T10:00:00Z' }
    vi.mocked(getConversations).mockResolvedValueOnce([{ id: 'new', messages: [answer] }])
    vi.mocked(getRuns).mockResolvedValueOnce([{ ...info, error: 'Too long.' }])
    await book.open(doc.id)
    expect(book.get(doc.id)).toMatchObject({ conversationId: 'new', drafts: { prompt: { text: '' } } })
    expect(book.get(doc.id).failed).toHaveLength(1)
  })

  it('makes way for the next message', async () => {
    const { book, doc } = workspace()
    await book.open(doc.id)
    book.failed(doc.id, { ...info, error: 'Too long.' })
    book.failed(doc.id, { ...info, id: 'x', conversationId: 'other', error: 'Too long.' })
    book.selectChat(doc.id, 'c')
    book.prompt(doc.id, { text: 'Something else' })
    vi.mocked(run).mockRejectedValueOnce(new RunError('Again.'))
    await book.send(doc.id)
    expect(book.get(doc.id).failed.map(({ id, error }) => [id === 'x', error])).toEqual([
      [true, 'Too long.'],
      [false, 'Again.'],
    ])
  })
})

describe('Stop', () => {
  it('ends the request at once while the note is still syncing', async () => {
    const { book, doc, vault } = workspace(note('hello world'), [file('Plan.md')])
    await book.open(doc.id)
    vault.sync.mockReturnValue(new Promise(() => {}))
    book.prompt(doc.id, { text: 'Read @Plan.md' })
    const sent = book.send(doc.id)
    await vi.waitFor(() => expect(vault.sync).toHaveBeenCalled())
    book.get(doc.id).pending!.controller.abort()
    await sent
    expect(book.get(doc.id).pending).toBeUndefined()
    expect(chatError(book.get(doc.id))).toBe('Stopped.')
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
    const sent = book.send(doc.id)
    await vi.waitFor(() => expect(vault.sync).toHaveBeenCalled())
    book.get(doc.id).pending!.controller.abort()
    await sent
    expect(chatError(book.get(doc.id))).toBe('Stopped.')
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
    await book.comment(doc.id, { thread: book.get(doc.id).drafts.comments[0] })
    expect(vault.doc.threads[0].messages.map((m) => m.text)).toEqual(['Capitalize it', 'Done.'])
    expect(book.get(doc.id).errors[id]).toBe('')
  })
})

it('leaves an answer unread until the chat shows it, and also a failure', async () => {
  const { book, doc, vault } = workspace()
  await book.open(doc.id)
  const unread = () => book.get(doc.id).unread
  const ask = async () => {
    book.set(doc.id, { unread: [] })
    book.prompt(doc.id, { text: 'What is this?' })
    await book.send(doc.id)
  }
  vi.mocked(run).mockResolvedValueOnce({ done: true, reply: 'A greeting.' })
  await ask()
  expect(unread()).toEqual([book.get(doc.id).conversationId])
  vi.mocked(run).mockRejectedValueOnce(new Error('No answer.'))
  await ask()
  expect(unread()).toEqual([book.get(doc.id).conversationId])
  // Whoever stops the assistant knows.
  vi.mocked(run).mockImplementationOnce(async () => {
    book.get(doc.id).pending!.controller.abort()
    throw new Error('Aborted.')
  })
  await ask()
  expect(unread()).toEqual([])
  // The reply to a comment is not in the chat.
  const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
  book.input(doc.id, id, 'What is this?')
  vi.mocked(run).mockResolvedValueOnce({ done: true, reply: 'A greeting.' })
  await book.comment(doc.id, { thread: book.get(doc.id).drafts.comments[0] })
  expect(vault.doc.threads[0].messages).toHaveLength(2)
  expect(unread()).toEqual([])
})

it('sends the servers a message mentions, and keeps with the answer what they were asked', async () => {
  const { book, doc, options } = workspace()
  options.session.ai.servers = [{ name: 'Tracker', host: 'tracker.example' }]
  await book.open(doc.id)
  const server = { server: 'Tracker', tool: 'list_issues', arguments: '{}', status: 'done' as const }
  const activity = [{ kind: 'server' as const, text: 'Used', server }]
  vi.mocked(run).mockResolvedValue({ done: true, reply: 'Three.', activity })
  book.prompt(doc.id, { text: 'Ask @Tracker' })
  await book.send(doc.id)
  expect(vi.mocked(run).mock.lastCall![0].servers).toEqual(['Tracker'])
  expect(book.get(doc.id).conversations[0].messages[1].activity).toEqual(activity)

  book.prompt(doc.id, { text: 'And then?' })
  await book.send(doc.id)
  expect(vi.mocked(run).mock.lastCall![0].servers).toBeUndefined()
})

it('sends what a comment mentions, but not with one that nobody answers', async () => {
  const doc = note('hello world')
  const { book, options } = workspace(doc, [doc, file('Trip.md')])
  options.session.ai.servers = [{ name: 'Tracker', host: 'tracker.example' }]
  await book.open(doc.id)
  vi.mocked(run).mockResolvedValue({ done: true, reply: 'Three.' })
  const comment = async (commentOnly = false) => {
    const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
    book.input(doc.id, id, 'Ask @Tracker about @Trip.md')
    await book.comment(doc.id, { thread: book.get(doc.id).drafts.comments[0], commentOnly })
  }
  await comment()
  expect(vi.mocked(run).mock.lastCall![0]).toMatchObject({ servers: ['Tracker'], autoIds: ['Trip.md'] })
  await comment(true)
  expect(run).toHaveBeenCalledOnce()
})

describe('a message that is sent again', () => {
  const chat = async () => {
    const all = workspace()
    const { book, doc } = all
    await book.open(doc.id)
    for (const text of ['One', 'Two']) {
      vi.mocked(run).mockResolvedValueOnce({ done: true, reply: `${text}!` })
      book.prompt(doc.id, { text })
      await book.send(doc.id)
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
    vi.mocked(run).mockImplementationOnce(async () => {
      expect(texts()).toEqual(['One', 'One!'])
      return { done: true, reply: '2!' }
    })
    await book.again(doc.id, messages[2], { text: '2' }, messages[1].id)
    const request = (id: string) => id.replace(/-(ai|user)$/, '')
    expect(vi.mocked(run).mock.lastCall![0]).toMatchObject({ prompt: '2', after: request(messages[1].id) })
    expect(texts()).toEqual(['One', 'One!', '2', '2!'])
    expect(book.get(doc.id).drafts.prompt.text).toBe('Not sent yet')

    book.showVersion(doc.id, conversationId, messages[2].id)
    expect(texts()).toEqual(['One', 'One!', 'Two', 'Two!'])
    vi.mocked(run).mockResolvedValueOnce({ done: true, reply: 'Three!' })
    book.prompt(doc.id, { text: 'Three' })
    await book.send(doc.id)
    expect(vi.mocked(run).mock.lastCall![0].after).toBe(request(messages[3].id))
    expect(texts()).toEqual(['One', 'One!', 'Two', 'Two!', 'Three', 'Three!'])
  })

  it('stays open for changes while another one is sent, or another chat or version shows', async () => {
    const { book, doc, messages, conversationId } = await chat()
    const editing = { id: messages[0].id, text: 'One, but shorter' }
    book.set(doc.id, { editing })
    vi.mocked(run).mockResolvedValue({ done: true, reply: 'Yes.' })
    book.prompt(doc.id, { text: 'Three' })
    await book.send(doc.id)
    await book.again(doc.id, messages[2], { text: 'Two' }, messages[1].id)
    book.showVersion(doc.id, conversationId, messages[2].id)
    book.selectChat(doc.id, 'other')
    book.selectChat(doc.id, conversationId)
    expect(book.get(doc.id).editing).toEqual(editing)
    await book.again(doc.id, messages[0], editing, '')
    expect(book.get(doc.id).editing).toBeUndefined()
  })

  it('keeps its new text when it fails, and finds a passage that moved', async () => {
    const { book, doc, vault, messages, texts } = await chat()
    vault.doc = { ...doc, text: 'Oh, hello world' }
    vi.mocked(run).mockRejectedValueOnce(new Error('No answer.'))
    const text = 'Explain @quote:1'
    const passages = [{ id: 1, from: 0, to: 5, quote: 'hello' }]
    await book.again(doc.id, { ...messages[0], passages }, { text, passages }, '')
    expect(vi.mocked(run).mock.lastCall![0]).toMatchObject({
      after: '',
      passages: [{ id: 1, from: 4, to: 9, quote: 'hello' }],
    })
    expect(chatError(book.get(doc.id))).toBe('No answer.')
    expect(book.get(doc.id).editing).toEqual({ id: messages[0].id, text, passages })
    expect(texts()).toEqual(['One', 'One!', 'Two', 'Two!'])
  })
})

describe('messages that wait', () => {
  /** A chat whose first message is on its way. `end` answers or fails the one that is. */
  const busy = async () => {
    const all = workspace()
    const { book, doc } = all
    await book.open(doc.id)
    let settle: { resolve: (event: RunEvent) => void; reject: (error: Error) => void }
    vi.mocked(run).mockImplementation(async (_prompt, signal, watch) => {
      watch!.started!()
      return new Promise((resolve, reject) => {
        settle = { resolve, reject }
        signal.addEventListener('abort', () => reject(signal.reason))
      })
    })
    const write = (text: string, passages?: Passage[]) => {
      book.prompt(doc.id, { text, passages })
      void book.send(doc.id)
    }
    write('One')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    const sent = () => vi.mocked(run).mock.calls.map(([{ prompt }]) => prompt)
    const next = (count: number) => vi.waitFor(() => expect(run).toHaveBeenCalledTimes(count))
    const texts = () => waiting(book.get(doc.id)).map(({ text }) => text)
    return {
      ...all,
      write,
      sent,
      next,
      texts,
      settle: (event: RunEvent) => settle.resolve(event),
      end: () => settle.resolve({ done: true, reply: 'Fine.' }),
      fail: () => settle.reject(new Error('No answer.')),
    }
  }

  it('go out together as soon as the answer is there', async () => {
    const { book, doc, write, sent, next, texts, end } = await busy()
    write('Two')
    write('About @quote:1', [{ id: 1, from: 0, to: 5, quote: 'hello' }])
    write('Three @quote:1', [{ id: 1, from: 6, to: 11, quote: 'world' }])
    expect(texts()).toEqual(['Two', 'About @quote:1', 'Three @quote:1'])
    expect(book.get(doc.id).drafts.prompt.text).toBe('')
    end()
    await next(2)
    expect(sent()[1]).toBe('Two\n\nAbout @quote:1\n\nThree @quote:2')
    expect(vi.mocked(run).mock.lastCall![0].passages).toEqual([
      { id: 1, from: 0, to: 5, quote: 'hello' },
      { id: 2, from: 6, to: 11, quote: 'world' },
    ])
    expect(texts()).toEqual([])
    write('Four')
    end()
    await next(3)
    expect(sent()[2]).toBe('Four')
    expect(book.get(doc.id).conversations[0].messages).toHaveLength(4)
  })

  it('stay when the answer is stopped, and the stopped message comes back', async () => {
    const { book, doc, write, sent, next, texts, end } = await busy()
    write('Two')
    write('Three')
    write('Four')
    book.get(doc.id).pending!.controller.abort()
    await vi.waitFor(() => expect(book.get(doc.id).pending).toBeUndefined())
    expect(texts()).toEqual(['Two', 'Three', 'Four'])
    expect(book.get(doc.id).drafts.prompt.text).toBe('One')
    expect(run).toHaveBeenCalledOnce()

    // The arrow sends one of them alone. Those after it follow together.
    void book.sendNow(doc.id, waiting(book.get(doc.id))[1])
    await next(2)
    expect(sent()[1]).toBe('Three')
    end()
    await next(3)
    expect(sent()[2]).toBe('Two\n\nFour')
  })

  it('follow a stopped message that is sent again', async () => {
    const { book, doc, write, sent, next } = await busy()
    write('Two')
    book.get(doc.id).pending!.controller.abort()
    await vi.waitFor(() => expect(book.get(doc.id).drafts.prompt.text).toBe('One'))
    write('One, but short')
    await next(2)
    expect(sent()[1]).toBe('One, but short\n\nTwo')
  })

  it('keep their order when they come back into a field that has something else in it', async () => {
    const { book, doc, write, texts, fail } = await busy()
    write('Two')
    book.prompt(doc.id, { text: 'Half a sent' })
    fail()
    await vi.waitFor(() => expect(chatError(book.get(doc.id))).toBe('No answer.'))
    expect(texts()).toEqual(['One', 'Two'])
    // Changing one puts what is in the field in its place.
    book.change(doc.id, waiting(book.get(doc.id))[0])
    expect(book.get(doc.id).drafts.prompt.text).toBe('One')
    expect(texts()).toEqual(['Half a sent', 'Two'])
    // From then on everything in the field knows where it belongs.
    book.change(doc.id, waiting(book.get(doc.id))[1])
    expect(texts()).toEqual(['Half a sent', 'One'])
    expect(book.get(doc.id).drafts).toMatchObject({ prompt: { text: 'Two' }, place: 2 })
    book.change(doc.id, waiting(book.get(doc.id))[0])
    expect(texts()).toEqual(['One', 'Two'])
    expect(book.get(doc.id).drafts).toMatchObject({ prompt: { text: 'Half a sent' }, place: 0 })
    book.unqueue(doc.id, waiting(book.get(doc.id))[0].id)
    expect(texts()).toEqual(['Two'])
  })

  it('go into the running work with the arrow, or right after it when it is over', async () => {
    const { book, doc, write, sent, next, texts, end } = await busy()
    write('Two')
    write('Three')
    const [two, three] = waiting(book.get(doc.id))
    await book.sendNow(doc.id, two)
    const { requestId } = vi.mocked(run).mock.lastCall![0]
    expect(vi.mocked(addToRun).mock.lastCall).toEqual([requestId, { id: two.id, prompt: 'Two' }])
    expect(texts()).toEqual(['Three'])
    // The server tells everybody who follows the run.
    const message = { prompt: 'One\n\nTwo', added: [two.id] }
    vi.mocked(run).mock.lastCall![2]!.update!({ stream: 'So far', progress: '', message })
    expect(book.get(doc.id).pending).toMatchObject({ stream: 'So far', user: { text: 'One\n\nTwo' } })

    vi.mocked(addToRun).mockRejectedValueOnce(new ApiError('The answer is already there.', 409))
    await book.sendNow(doc.id, three)
    expect(texts()).toEqual(['Three'])
    end()
    await next(2)
    expect(sent()[1]).toBe('Three')
    expect(book.get(doc.id).conversations[0].messages[0].text).toBe('One\n\nTwo')
  })

  it('stay away when they were removed before the server said that it is too late', async () => {
    const { book, doc, write, texts } = await busy()
    write('Two')
    let refuse!: () => void
    vi.mocked(addToRun).mockImplementationOnce(
      () => new Promise((_, reject) => (refuse = () => reject(new ApiError('Too late.', 409)))),
    )
    const [two] = waiting(book.get(doc.id))
    const asked = book.sendNow(doc.id, two)
    book.unqueue(doc.id, two.id)
    refuse()
    await asked
    expect(texts()).toEqual([])
  })

  it('wait for the owner when a change could not be made', async () => {
    const { book, doc, editor, write, texts, settle } = await busy()
    write('Two')
    editor.apply.mockReturnValueOnce(false)
    settle(capitalize)
    await vi.waitFor(() => expect(book.get(doc.id).pending).toBeUndefined())
    expect(texts()).toEqual(['Two'])
    expect(run).toHaveBeenCalledOnce()
  })

  it('also go out while another note is open', async () => {
    const { doc, vault, write, sent, next, end } = await busy()
    write('Two')
    vi.mocked(vault.read).mockResolvedValue({ ...doc, text: 'hello again' })
    vault.doc = note('Something else', { id: 'other' })
    end()
    await next(2)
    expect(sent()[1]).toBe('Two')
    expect(vi.mocked(run).mock.lastCall![0]).toMatchObject({ documentId: 'page', text: 'hello again' })
  })
})

it.each(['chat', 'comment'])(
  'makes the changes of a %s that it took, also when the note is left just then',
  async (kind) => {
    const thread: Thread = {
      id: 't',
      documentId: 'page',
      baseRevision: 1,
      from: 0,
      to: 5,
      quote: 'hello',
      visible: 'hello',
      prefix: '',
      suffix: ' world',
      status: 'open',
      updatedAt: '',
      messages: [],
    }
    const { book, doc, vault, options } = workspace(note('hello world', { threads: [thread] }))
    await book.open(doc.id)
    let { text } = doc
    Object.assign(options, { recent: new RecentEditors() })
    Object.assign(vault, {
      read: async () => ({ ...doc, text }),
      editNote: async (_id: string, change: (text: string) => string) => void (text = change(text)),
    })
    vi.mocked(run).mockResolvedValue(capitalize)
    vi.mocked(claimChanges).mockImplementationOnce(async () => {
      vault.doc = note('other', { id: 'other', path: 'Other.md' })
      await book.open('other')
      return { taken: true }
    })
    if (kind === 'chat') {
      book.prompt(doc.id, { text: 'Capitalize it' })
      await book.send(doc.id)
    } else {
      book.input(doc.id, thread.id, 'Capitalize it')
      await book.comment(doc.id, { thread })
    }
    expect(vi.mocked(reportOutcome).mock.lastCall![1]).toBe('applied')
    expect(text).toBe('Hello world')
  },
)

describe('browser UI actions', () => {
  it('runs UI actions when the chat is still active and skips them if the user left', async () => {
    const onUIAction = vi.fn()
    const { book, doc } = workspace()
    book.props.onUIAction = onUIAction
    await book.open(doc.id)
    book.chat = doc.id
    book.prompt(doc.id, { text: 'Open pancakes' })
    vi.mocked(run).mockResolvedValueOnce({
      done: true,
      reply: 'Opened Pancakes.',
      ui: [{ entryId: 'pancakes', path: 'Pancakes.md' }],
    })
    await book.send(doc.id)
    expect(onUIAction).toHaveBeenCalledWith([{ entryId: 'pancakes', path: 'Pancakes.md' }], {
      id: book.get(doc.id).conversationId,
      documentId: doc.id,
      folder: undefined,
    })

    onUIAction.mockClear()
    book.prompt(doc.id, { text: 'Switch theme' })
    vi.mocked(run).mockImplementationOnce(async () => {
      book.chat = 'other-note'
      return { done: true, reply: 'Switched.', ui: [{ theme: 'dark' }] }
    })
    await book.send(doc.id)
    expect(onUIAction).not.toHaveBeenCalled()
  })
})
