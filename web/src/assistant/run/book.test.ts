import 'fake-indexeddb/auto'
import { expect, it, vi } from 'vitest'
import { getCommentActivity, getConversations, getEdits } from '../../api'
import { Book } from './book'
import type { Pending } from '../state/pageState'
import { waiting } from '../state/pageState'
import { readPrivate } from '../state/pageStorage'
import { note, file, workspace } from '../testing'

vi.mock('../../api', async (original) => ({
  ...(await original<typeof import('../../api')>()),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  getCommentActivity: vi.fn(async () => ({})),
}))
vi.mock('../state/pageStorage', async (original) => {
  const storage = await original<typeof import('../state/pageStorage')>()
  return { ...storage, readPrivate: vi.fn(storage.readPrivate) }
})

it('keeps unposted comments separate for repeated passages and resumes the right draft', () => {
  const { book, doc } = workspace(note('one one'))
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

it('keeps the unsent prompt and its passages when another chat is opened', () => {
  const { book } = workspace()
  const prompt = {
    model: 'other',
    text: 'Shorten @quote:1',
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

it('adds what is typed while the stored drafts load to those drafts', async () => {
  const session = { trusted: true, ownerId: 'owner', vaultId: 'slow drafts' }
  const { book, doc } = workspace(note('one two'), [], session)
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

it('does not replace the stored drafts when they could not be read', async () => {
  const session = { trusted: true, ownerId: 'owner', vaultId: 'unread drafts' }
  const { book, doc, options } = workspace(note('one two'), [], session)
  const stored = new Book({ ...book.props })
  await stored.open(doc.id)
  stored.prompt(doc.id, { text: 'Compare the two' })

  // Safari loses its connection to the database when it was in the background.
  vi.mocked(readPrivate).mockRejectedValueOnce(new Error('Connection lost.'))
  await book.open(doc.id)
  expect(options.onError).toHaveBeenCalledExactlyOnceWith('Connection lost.')
  book.prompt(doc.id, { text: 'and explain them' })
  await book.open(doc.id)
  expect(book.get(doc.id).drafts.prompt.text).toBe('Compare the two\nand explain them')
  const later = new Book({ ...book.props })
  await later.open(doc.id)
  expect(later.get(doc.id).drafts.prompt.text).toBe('Compare the two\nand explain them')
})

it('puts a request that is used again before what is typed', () => {
  const { book } = workspace()
  const request = { text: 'Shorten @quote:1', passages: [{ id: 1, from: 0, to: 3, quote: 'one' }] }
  book.prompt('page', { text: 'Half written', model: 'other' })
  book.reuse('page', request)
  // The button is still there, and a second press changes nothing.
  book.reuse('page', request)
  const text = 'Shorten @quote:1\nHalf written'
  expect(book.get('page').drafts.prompt).toMatchObject({ ...request, text, model: 'other' })

  book.input('page', 'thread', 'Half a reply')
  book.reuse('page', { text: 'Shorten it' }, 'thread')
  expect(book.get('page').drafts.inputs.thread.text).toBe('Shorten it\nHalf a reply')
})

it('finds what answers did and changed again, and keeps what it knows already', async () => {
  const { book, doc } = workspace()
  const edit = { from: 0, to: 5, expected: 'hello', replacement: 'Hello' }
  const activity = [{ kind: 'write' as const, text: 'Edited', path: 'Page.md' }]
  vi.mocked(getEdits).mockImplementationOnce(async () => {
    book.addWork(doc.id, 'new', { activity, edits: [edit] })
    return { old: [edit] }
  })
  vi.mocked(getCommentActivity).mockResolvedValueOnce({ old: activity })
  for (let i = 0; i < 2; i++) {
    await book.open(doc.id)
    expect(book.get(doc.id).edits).toEqual({ old: [edit], new: [edit] })
    expect(book.get(doc.id).did).toEqual({ old: activity, new: activity })
  }
})

it('keeps messages that wait until the owner sends them, without those that are answered', async () => {
  const session = { trusted: true, ownerId: 'owner', vaultId: 'waiting' }
  const { book, doc } = workspace(note('one two'), [], session)
  await book.open(doc.id)
  const queue = ['a', 'b'].map((id) => ({ id, conversationId: 'c', text: `Message ${id}` }))
  book.set(doc.id, { conversationId: 'c', drafts: { ...book.get(doc.id).drafts, queue } })
  book.back(doc.id, { id: 'z', conversationId: 'c', text: 'Stopped' })
  // The app was closed before it knew that the server has the first one.
  const messages = [
    { id: 'a-user', author: 'user' as const, text: 'Message a', at: '' },
    { id: 'a-ai', author: 'ai' as const, text: 'Fine.', at: '' },
  ]
  vi.mocked(getConversations).mockResolvedValueOnce([{ id: 'c', messages }])
  const later = new Book({ ...book.props })
  await later.open(doc.id)
  expect(later.get(doc.id).paused).toBe(true)
  expect(later.get(doc.id).pending).toBeUndefined()
  expect(waiting(later.get(doc.id))).toEqual([queue[1]])
  // It came back from the server, so it goes first.
  later.set(doc.id, { pending: { ai: true, user: messages[0], controller: new AbortController() } })
  await later.send(doc.id)
  expect(waiting(later.get(doc.id)).map(({ text }) => text)).toEqual(['Stopped', 'Message b'])
})

it('answers a question with what the owner writes in the chat', async () => {
  const { book, doc } = workspace()
  const answer = vi.fn(async () => true)
  const pending: Pending = {
    user: { id: 'r-user', author: 'user', text: 'Paint it', at: '' },
    controller: new AbortController(),
    conversationId: 'chat',
    ai: true,
    question: { id: 'q', question: 'Which color?', choices: [{ label: 'Blue' }, { label: 'Red' }], answer },
  }
  book.set(doc.id, { conversationId: 'chat', pending })
  const passages = [{ id: 1, from: 0, to: 5, quote: 'hello' }]
  book.prompt(doc.id, { text: 'Like @quote:1, but green', passages, model: 'other' })
  await book.send(doc.id)
  expect(answer.mock.lastCall).toEqual([{ words: 'Like “hello”, but green' }])
  expect(book.get(doc.id).drafts).toMatchObject({ prompt: { text: '', model: 'other' }, queue: [] })

  // It comes back when it did not get there.
  answer.mockResolvedValue(false)
  book.prompt(doc.id, { text: 'Green' })
  await book.send(doc.id)
  expect(book.get(doc.id).drafts.prompt).toMatchObject({ text: 'Green', model: 'other' })
  const sent = book.send(doc.id)
  book.prompt(doc.id, { text: 'And add a frame' })
  await sent
  expect(book.get(doc.id).drafts.prompt.text).toBe('Green\nAnd add a frame')

  // A message that waits already can be the answer too.
  const waits = { id: 'w', conversationId: 'chat', text: 'Yellow' }
  book.set(doc.id, { drafts: { ...book.get(doc.id).drafts, queue: [waits] } })
  await book.sendNow(doc.id, waits)
  expect(book.get(doc.id).drafts.queue).toEqual([waits])
  answer.mockResolvedValue(true)
  await book.sendNow(doc.id, waits)
  expect(answer.mock.lastCall).toEqual([{ words: 'Yellow' }])
  expect(book.get(doc.id).drafts.queue).toEqual([])

  // Not in another chat.
  book.set(doc.id, { conversationId: 'other' })
  answer.mockClear()
  await book.send(doc.id)
  expect(answer).not.toHaveBeenCalled()
  expect(waiting(book.get(doc.id))).toHaveLength(1)
})

it('loads chats of a folder without asking for note edits or comment activity', async () => {
  const folder = file('Studies/Thesis', { id: 'f-thesis', kind: 'folder' })
  const { book } = workspace(note('one'), [folder])
  vi.mocked(getConversations).mockClear()
  vi.mocked(getEdits).mockClear()
  vi.mocked(getCommentActivity).mockClear()
  const chats = [{ id: 'fc1', title: 'Outline', messages: [] }]
  vi.mocked(getConversations).mockResolvedValueOnce(chats)

  await book.load(folder.id)

  expect(getConversations).toHaveBeenCalledExactlyOnceWith(folder.id, expect.any(AbortSignal))
  expect(getEdits).not.toHaveBeenCalled()
  expect(getCommentActivity).not.toHaveBeenCalled()
  expect(book.get(folder.id).conversations).toEqual(chats)
})
