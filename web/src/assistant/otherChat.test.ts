import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  addToRun,
  claimChanges,
  continueRun,
  dropNext,
  getConversations,
  getRuns,
  keepNext,
  type Conversation,
  type RunEvent,
  type RunInfo,
} from '../api'
import { Book } from './run/book'
import { allChats, chatPending, shownChat, waiting } from './state/pageState'
import { readPrivate } from './state/pageStorage'
import { follow, run, RunError } from './run/run'
import { note, workspace } from './testing'

vi.mock('./run/run', async (original) => ({
  ...(await original<typeof import('./run/run')>()),
  run: vi.fn(),
  follow: vi.fn(),
}))
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  addToRun: vi.fn(async () => {}),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  getCommentActivity: vi.fn(async () => ({})),
  getRuns: vi.fn(async () => []),
  claimChanges: vi.fn(async () => ({ taken: true })),
  reportOutcome: vi.fn(async () => ({})),
  continueRun: vi.fn(async () => ({ id: 'r' })),
  keepNext: vi.fn(async () => {}),
  dropNext: vi.fn(async () => {}),
}))
beforeEach(() => {
  for (const mock of [run, follow, keepNext, dropNext, addToRun, continueRun]) vi.mocked(mock).mockReset()
  vi.mocked(getRuns).mockReset().mockResolvedValue([])
  vi.mocked(getConversations).mockReset().mockResolvedValue([])
  vi.mocked(claimChanges).mockReset().mockResolvedValue({ taken: true })
})

const settled = () => new Promise((resolve) => setTimeout(resolve, 20))
const at = '2026-12-26T10:00:00Z'
const chat = (id: string): Conversation => ({
  id,
  messages: [
    { id: `${id}1-user`, author: 'user', text: `Question in ${id}`, at },
    { id: `${id}1-ai`, author: 'ai', text: `Answer in ${id}`, at },
  ],
})
const elsewhere = (id: string, fields: Partial<RunInfo> = {}): RunInfo => ({
  id: 'x',
  documentId: id,
  conversationId: 'a',
  prompt: 'From the phone',
  at,
  ...fields,
})

/** A note with these chats, whose messages wait for `answers` or `failures`. */
async function open(...chats: string[]) {
  const all = workspace()
  const { book, doc } = all
  vi.mocked(getConversations).mockResolvedValue(chats.map(chat))
  const answers: ((event?: RunEvent) => void)[] = []
  const failures: ((error: Error) => void)[] = []
  vi.mocked(run).mockImplementation((_request, _signal, watch) => {
    watch!.started!()
    return new Promise((resolve, reject) => {
      answers.push(resolve)
      failures.push(reject)
    })
  })
  await book.open(doc.id)
  const send = (text: string) => {
    book.prompt(doc.id, { ...book.get(doc.id).drafts.prompt, text })
    void book.send(doc.id)
  }
  const sent = () => vi.mocked(run).mock.calls.map(([{ conversationId, prompt }]) => [conversationId, prompt])
  const field = () => book.get(doc.id).drafts.prompt.text
  return { ...all, id: doc.id, send, sent, field, answers, failures }
}

it('answers in several chats of a note at once', async () => {
  const { book, id, send, sent, answers } = await open('a', 'b')
  send('One')
  send('Two')
  await vi.waitFor(() => expect(keepNext).toHaveBeenCalledOnce())
  book.selectChat(id, 'b')
  const page = () => book.get(id)
  expect(chatPending(page())).toBeUndefined()
  expect(shownChat(page()).messages).toHaveLength(2)
  expect(waiting(page())).toEqual([])
  // A message here doesn't wait for the answer there.
  send('Three')
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  expect(chatPending(page())?.user.text).toBe('Three')
  answers[1]({ done: true, reply: 'Done.' })
  await vi.waitFor(() => expect(chatPending(page())).toBeUndefined())
  expect(chatPending(page(), 'a')?.user.text).toBe('One')
  answers[0]({ done: true, reply: 'Done.' })
  await vi.waitFor(() => expect(answers).toHaveLength(3))
  expect(page().conversationId).toBe('b')
  expect(dropNext).not.toHaveBeenCalled()
  answers[2]({ done: true, reply: 'Done.' })
  expect(sent()).toEqual([
    ['a', 'One'],
    ['b', 'Three'],
    ['a', 'Two'],
  ])
  await vi.waitFor(() => expect(page().unread.map(({ chat }) => chat)).toEqual(['b', 'a', 'a']))
  const texts = (chat: string) => shownChat(page(), chat).messages.map((m) => m.text)
  expect(texts('a')).toEqual(['Question in a', 'Answer in a', 'One', 'Done.', 'Two', 'Done.'])
  expect(texts('b')).toEqual(['Question in b', 'Answer in b', 'Three', 'Done.'])
})

it('finds a new chat again while its first answer is on its way, and when that failed', async () => {
  const { book, id, send, failures } = await open('a')
  book.selectChat(id)
  const { conversationId } = book.get(id)
  send('One')
  await vi.waitFor(() => expect(failures).toHaveLength(1))
  book.selectChat(id, 'a')
  const listed = () => allChats(book.get(id)).map((c) => [c.id, c.messages[0].text])
  const all = [
    [conversationId, 'One'],
    ['a', 'Question in a'],
  ]
  expect(listed()).toEqual(all)
  failures[0](new RunError('Too long.'))
  await settled()
  expect(listed()).toEqual(all)
  // Its message comes back there, and not into the field of the open chat.
  expect(book.get(id).drafts).toMatchObject({
    prompt: { text: '' },
    queue: [{ conversationId, text: 'One' }],
  })
})

it('shows what changed in the other chats of the note while an answer is on its way', async () => {
  const { book, id, send, answers } = await open('a', 'b')
  send('One')
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  const named = { ...chat('b'), title: 'Films' }
  vi.mocked(getConversations).mockResolvedValue([chat('a'), named])
  await book.refresh(id)
  expect(book.get(id).conversations[1]).toEqual(named)
  expect(chatPending(book.get(id))?.user.text).toBe('One')
})

it('asks again when something changed here before the chats came', async () => {
  const { book, id } = await open('a')
  let answer = (_: Conversation[]) => {}
  vi.mocked(getConversations).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
  const asked = book.refresh(id)
  book.named(id, 'a', 'Films')
  vi.mocked(getConversations).mockResolvedValue([{ ...chat('a'), title: 'Films' }, chat('b')])
  answer([chat('a')])
  await asked
  expect(book.get(id).conversations.map(({ title }) => title)).toEqual(['Films', undefined])
})

it('leaves the open chat alone when another device writes in a different one', async () => {
  const { book, id, send, sent, field } = await open('a', 'b')
  book.selectChat(id, 'b')
  book.prompt(id, { text: 'Half written' })
  let fail = (_: Error) => {}
  vi.mocked(follow).mockImplementation(() => new Promise((_, reject) => (fail = reject)))
  vi.mocked(getRuns).mockResolvedValue([elsewhere(id)])
  await book.refresh(id)
  expect(book.get(id)).toMatchObject({ conversationId: 'b', running: [{ conversationId: 'a' }] })
  vi.mocked(getRuns).mockResolvedValue([])
  fail(new RunError('Too long.'))
  await settled()
  expect(book.get(id).running).toEqual([])
  expect(field()).toBe('Half written')
  expect(book.get(id).drafts.queue).toEqual([])
  send('Half written for b')
  expect(sent()).toEqual([['b', 'Half written for b']])
})

it('shows the chat where something happens when the note is opened', async () => {
  const all = workspace()
  vi.mocked(getConversations).mockResolvedValue([chat('a')])
  vi.mocked(follow).mockReturnValue(new Promise(() => {}))
  vi.mocked(getRuns).mockResolvedValue([elsewhere(all.doc.id, { conversationId: 'new' })])
  await all.book.open(all.doc.id)
  expect(all.book.get(all.doc.id).conversationId).toBe('new')
})

it('sends a message only once when Continue follows one that came back', async () => {
  const { book, id, sent, field, failures } = await open()
  book.prompt(id, { text: 'Review 40 papers' })
  void book.send(id)
  await vi.waitFor(() => expect(failures).toHaveLength(1))
  book.prompt(id, { text: 'Half written' })
  failures[0](new RunError('The provider is busy.'))
  await settled()
  expect(waiting(book.get(id))).toMatchObject([{ text: 'Review 40 papers' }])
  vi.mocked(follow).mockResolvedValue({ done: true, reply: 'Reviewed.' })
  await book.goOn(id, book.get(id).failed[0])
  expect(continueRun).toHaveBeenCalled()
  expect(book.get(id).drafts.queue).toEqual([])
  expect(field()).toBe('Half written')
  expect(sent()).toHaveLength(1)
})

it('empties the field when a message that seemed lost is on the server', async () => {
  const { book, id, field } = await open()
  vi.mocked(run).mockReset().mockRejectedValue(new TypeError('The server cannot be reached.'))
  book.prompt(id, { text: 'Review 40 papers' })
  await book.send(id)
  expect(field()).toBe('Review 40 papers')
  const [[{ requestId, conversationId }]] = vi.mocked(run).mock.calls
  vi.mocked(follow).mockReturnValue(new Promise(() => {}))
  vi.mocked(getRuns).mockResolvedValue([
    elsewhere(id, { id: requestId, conversationId, prompt: 'Review 40 papers' }),
  ])
  await book.refresh(id)
  expect(field()).toBe('')
  expect(book.get(id).errors[conversationId!]).toBe('')
})

it('keeps an answer when only the wait for its changes fails', async () => {
  const { book, id, field } = await open('a')
  vi.mocked(follow).mockResolvedValue({ done: true, reply: 'Done.' })
  vi.mocked(claimChanges).mockRejectedValue(new TypeError('The server cannot be reached.'))
  vi.mocked(getRuns).mockResolvedValueOnce([elsewhere(id)])
  await book.refresh(id)
  await settled()
  expect(field()).toBe('')
  expect(book.get(id)).toMatchObject({ running: [], errors: { a: '' } })
})

it('lets nothing go out after another try whose changes do not fit', async () => {
  const { book, id, send, answers, editor } = await open('a')
  const [question] = book.get(id).conversations[0].messages
  void book.again(id, question, question, '')
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  send('Next')
  await vi.waitFor(() => expect(keepNext).toHaveBeenCalledOnce())
  editor.apply.mockReturnValueOnce(false)
  answers[0]({ done: true, reply: 'x', edits: [{ from: 0, to: 5, expected: 'hello', replacement: 'Hello' }] })
  await vi.waitFor(() => expect(dropNext).toHaveBeenCalledOnce())
  expect(waiting(book.get(id))).toMatchObject([{ text: 'Next', held: true }])
  expect(run).toHaveBeenCalledOnce()
})

it('finds the passage of a message that came back after the note changed above it', async () => {
  const { book, doc, id, failures, vault } = await open()
  book.follow(doc)
  book.prompt(id, { text: 'Explain @quote:1', passages: [{ id: 1, from: 6, to: 11, quote: 'world' }] })
  void book.send(id)
  await vi.waitFor(() => expect(failures).toHaveLength(1))
  vault.doc = { ...doc, text: 'Oh, hello world' }
  book.follow(vault.doc)
  failures[0](new Error('Offline.'))
  await settled()
  void book.send(id)
  await vi.waitFor(() => expect(failures).toHaveLength(2))
  expect(vi.mocked(run).mock.lastCall![0].passages).toEqual([{ id: 1, from: 10, to: 15, quote: 'world' }])
})

it('forgets only the deleted chat of a note that is not open', async () => {
  const session = { trusted: true, ownerId: 'owner', vaultId: 'forget' }
  const { book, doc } = workspace(note('x'), [], session)
  vi.mocked(getConversations).mockResolvedValue([chat('a'), chat('b')])
  await book.open(doc.id)
  const kept = async () => (await readPrivate(book.props.session, 'chat', doc.id))?.map((c) => c.id)
  await vi.waitFor(async () => expect(await kept()).toEqual(['a', 'b']))
  new Book({ ...book.props }).forget(doc.id, 'b')
  await vi.waitFor(async () => expect(await kept()).toEqual(['a']))
})

it('sends a message that waits in a chat that the owner has left again', async () => {
  const { book, id, send, sent, answers } = await open('a', 'b')
  send('One')
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  send('Two')
  book.selectChat(id, 'b')
  // The server gets a copy too, for the case that this page is closed.
  await vi.waitFor(() => expect(keepNext).toHaveBeenCalled())
  expect(vi.mocked(keepNext).mock.lastCall![1]).toMatchObject({ conversationId: 'a', prompt: 'Two' })
  answers[0]({ done: true, reply: 'Done.' })
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  expect(sent()).toEqual([
    ['a', 'One'],
    ['a', 'Two'],
  ])
})

it('lists a new chat whose first message is on its way', async () => {
  const { book, id, send, answers } = await open('a')
  send('One')
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  book.selectChat(id)
  const { conversationId } = book.get(id)
  send('Two')
  book.selectChat(id, 'a')
  expect(allChats(book.get(id)).map((c) => [c.id, c.messages[0].text])).toEqual([
    [conversationId, 'Two'],
    ['a', 'Question in a'],
  ])
})

it('drops what waits in a chat that is deleted', async () => {
  const { book, id, send, sent, answers } = await open('a', 'b')
  book.selectChat(id, 'b')
  send('One')
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  send('Two')
  book.selectChat(id, 'a')
  book.forget(id, 'b')
  expect(book.get(id)).toMatchObject({ running: [], drafts: { queue: [] } })
  answers[0]({ done: true, reply: 'Done.' })
  await settled()
  expect(sent()).toEqual([['b', 'One']])
})

it('goes on once with an answer that failed, however often the owner asks for it', async () => {
  const { book, id, send, sent, answers } = await open('a')
  book.failed(id, elsewhere(id, { error: 'The model is busy.' }))
  const [failed] = book.get(id).failed
  let goes!: () => void
  vi.mocked(continueRun).mockImplementation(
    () => new Promise((resolve) => (goes = () => resolve({ id: 'x' }))),
  )
  vi.mocked(follow).mockReturnValue(new Promise(() => {}))
  void book.goOn(id, failed)
  void book.goOn(id, failed)
  // What is written meanwhile waits for it.
  send('Two')
  goes()
  await settled()
  expect(continueRun).toHaveBeenCalledOnce()
  expect(follow).toHaveBeenCalledOnce()
  expect(book.get(id).running[0].user.text).toBe('From the phone')
  expect(answers).toHaveLength(0)
  expect(sent()).toEqual([])
  expect(waiting(book.get(id)).map((message) => message.text)).toEqual(['Two'])
})
