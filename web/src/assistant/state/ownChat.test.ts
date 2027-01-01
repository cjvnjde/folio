import { beforeEach, expect, it, vi } from 'vitest'
import { getChat, getConversations, getRuns, type RunInfo } from '../../api'
import type { Patch } from '../../markdown/passages'
import { chatOf, chatTitle, keyOf, pageOf } from './ownChat'
import { emptyPage } from './pageState'
import { left } from '../../lib/left'
import { follow, run } from '../run/run'
import { workspace } from '../testing'

vi.mock('../run/run', async (original) => ({
  ...(await original<typeof import('../run/run')>()),
  run: vi.fn(),
  follow: vi.fn(),
}))
vi.mock('../../api', async (original) => ({
  ...(await original<typeof import('../../api')>()),
  getChat: vi.fn(async (id: string) => ({ id, messages: [] })),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  getCommentActivity: vi.fn(async () => ({})),
  getRuns: vi.fn(async () => []),
  claimChanges: vi.fn(async () => ({ taken: true })),
  reportOutcome: vi.fn(async () => ({})),
}))
beforeEach(() => {
  vi.mocked(run).mockReset()
  vi.mocked(getConversations).mockClear()
})

const key = keyOf('c')
const message = (id: string, role: 'user' | 'assistant', text: string) => ({
  id,
  role,
  text,
  author: role === 'user' ? 'owner' : 'ai',
  at: '',
})

it('knows a chat by its key, and a note by its ID', () => {
  expect(chatOf(key)).toBe('c')
  expect(chatOf('note')).toBeUndefined()
  expect(pageOf({ conversationId: 'c' })).toBe(key)
  expect(pageOf({ documentId: 'note', conversationId: 'c' })).toBe('note')
})

it('is called by its name, or else how it starts', () => {
  const conversation = { id: 'c', messages: [message('1', 'user', ' Slow   films\nplease')] }
  const page = { ...emptyPage, conversationId: 'c', conversations: [conversation] }
  expect(chatTitle(emptyPage)).toBe('')
  expect(chatTitle(page)).toBe('Slow films')
  expect(chatTitle({ ...page, conversations: [{ ...conversation, title: 'Films' }] })).toBe('Films')
  // Nothing of it is in the history when its first answer failed.
  const failed = [{ id: 'r', conversationId: 'c', prompt: 'Slow films', at: '', error: 'No' }]
  expect(chatTitle({ ...page, conversations: [], failed })).toBe('Slow films')
})

it('sends a message that says nothing about a note', async () => {
  const { book, vault, options } = workspace()
  Object.assign(options, { own: { id: 'c' } })
  await book.load(key)
  vi.mocked(run).mockResolvedValue({ done: true, reply: 'Hello.' })
  book.prompt(key, { text: 'Hi' })
  await book.send(key)
  const sent = vi.mocked(run).mock.lastCall![0]
  expect(sent).toMatchObject({ prompt: 'Hi', text: '', conversationId: 'c' })
  const { documentId, pageId, baseRevision } = sent
  expect([documentId, pageId, baseRevision]).toEqual([undefined, undefined, undefined])
  // What was written last is there for the assistant to read.
  expect(vault.flush).toHaveBeenCalled()
  expect(vault.sync).toHaveBeenCalled()
  // The list of chats of a note has nothing to do with it.
  expect(getConversations).not.toHaveBeenCalled()
})

it('changes a note that was opened meanwhile in its editor, so that it can be undone there', async () => {
  const { book, doc, vault, editor, options } = workspace()
  Object.assign(options, { recent: { prepare: (_: string, text: string) => ({ text, remember() {} }) } })
  const editOther = vi.fn()
  Object.assign(vault, { editOther })
  vi.mocked(run).mockImplementation(async () => {
    const edits = [{ from: 0, to: 5, expected: 'hello', replacement: 'Hello' }]
    return { done: true, reply: 'Done.', actions: [{ kind: 'edit', path: doc.path, entry: doc, edits }] }
  })
  book.prompt(key, { text: 'Capitalize it' })
  await book.send(key)
  const patch: Patch = { from: 0, to: 5, quote: 'hello', replacement: 'Hello' }
  expect(editor.apply).toHaveBeenCalledWith('hello world', [patch], [])
  expect(editOther).not.toHaveBeenCalled()
  expect(book.get(key).errors.c).toBe('')
})

it('goes on in several chats at once, and tells where there is news', async () => {
  const { book } = workspace()
  let answer = (_: { done: boolean; reply: string }) => {}
  vi.mocked(run).mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
  vi.mocked(run).mockResolvedValueOnce({ done: true, reply: 'Quick.' })
  book.prompt(key, { text: 'Slow one' })
  book.prompt(keyOf('d'), { text: 'Quick one' })
  const slow = book.send(key)
  await book.send(keyOf('d'))
  expect(book.news()).toEqual(['d'])
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
  answer({ done: true, reply: 'Slow.' })
  await slow
  expect(book.news()).toEqual(['c', 'd'])
})

it('tells of news in the chat of a note, unless that note is open', () => {
  const { book } = workspace()
  book.set('note', { conversationId: 'n', unread: [{ chat: 'n', question: 'q-user' }] })
  expect(book.news()).toEqual(['n'])
  expect(book.news('note')).toEqual([])
  expect(book.news('other')).toEqual(['n'])
  // The open chat of the note is another one.
  book.set('note', { conversationId: 'm' })
  expect(book.news('note')).toEqual(['n'])
})

it('shows an answer that the server still works on', async () => {
  const { book } = workspace()
  const info: RunInfo = { id: 'r', conversationId: 'c', prompt: 'Long research', at: '' }
  vi.mocked(getRuns).mockResolvedValueOnce([{ ...info, conversationId: 'other' }, info])
  let end = (_?: undefined) => {}
  vi.mocked(follow).mockImplementation(() => new Promise((resolve) => (end = resolve)))
  await book.load(key)
  await vi.waitFor(() => expect(book.get(key).running[0].user.text).toBe('Long research'))
  end()
})

it('takes the name that the server found, and keeps it with the next answer', async () => {
  const { book } = workspace()
  const messages = [message('r-user', 'user', 'Hi'), message('r-ai', 'assistant', 'Hello.')]
  vi.mocked(getChat).mockResolvedValueOnce({ id: 'c', title: 'A greeting', messages })
  await book.load(key)
  expect(chatTitle(book.get(key))).toBe('A greeting')
  book.addTurn(key, 'c', message('s-user', 'user', 'More'), message('s-ai', 'assistant', 'Sure.'))
  expect(chatTitle(book.get(key))).toBe('A greeting')
  book.named(key, 'c', 'Greetings')
  expect(chatTitle(book.get(key))).toBe('Greetings')
})

it('is empty after it was deleted, also when an answer was on its way', async () => {
  const { book } = workspace()
  vi.mocked(run).mockImplementation(
    (_, signal) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error))),
  )
  await book.load(key)
  book.prompt(key, { text: 'Never mind' })
  const sent = book.send(key)
  await vi.waitFor(() => expect(run).toHaveBeenCalled())
  const { signal } = book.get(key).running[0].controller
  book.forget(key, 'c')
  await sent
  expect(signal.reason).toBe(left)
  expect(book.get(key)).toMatchObject({ conversations: [], drafts: emptyPage.drafts, conversationId: 'c' })
  expect(book.get(key).running).toEqual([])
  expect(chatTitle(book.get(key))).toBe('')
})

it('leaves the other chats of a note when one is deleted', () => {
  const { book, doc } = workspace()
  const chat = (id: string) => ({ id, messages: [message(id, 'user', id)] })
  book.set(doc.id, { conversations: [chat('a'), chat('b')], conversationId: 'a' })
  book.forget(doc.id, 'a')
  expect(book.get(doc.id).conversations.map(({ id }) => id)).toEqual(['b'])
  expect(book.get(doc.id).conversationId).not.toBe('a')
})
