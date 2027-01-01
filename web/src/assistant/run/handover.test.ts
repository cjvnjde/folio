import { beforeEach, expect, it, vi } from 'vitest'
import {
  ApiError,
  dropNext,
  getConversations,
  getRuns,
  keepNext,
  type NextMessage,
  type RunEvent,
  type RunInfo,
} from '../../api'
import { waiting } from '../state/pageState'
import { follow, run, RunError } from './run'
import { file, note, workspace } from '../testing'

vi.mock('./run', async (original) => ({
  ...(await original<typeof import('./run')>()),
  run: vi.fn(),
  follow: vi.fn(),
}))
vi.mock('../../api', async (original) => ({
  ...(await original<typeof import('../../api')>()),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  getCommentActivity: vi.fn(async () => ({})),
  getRuns: vi.fn(async () => []),
  claimChanges: vi.fn(async () => ({ outcome: 'applied' })),
  continueRun: vi.fn(async () => ({})),
  keepNext: vi.fn(async () => {}),
  dropNext: vi.fn(async () => {}),
}))
beforeEach(() => {
  for (const mock of [run, follow, keepNext, dropNext]) vi.mocked(mock).mockReset()
})

/** A chat whose first message is on the server. `answer` ends what is on its way. */
async function busy() {
  const all = workspace(note('hello world'), [note('hello world'), file('Plan.md')])
  const { book, doc } = all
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
  send('One')
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  return { ...all, id: doc.id, send, answers, failures, first: vi.mocked(run).mock.calls[0][0].requestId }
}
const told = () => vi.mocked(keepNext).mock.lastCall as [string, NextMessage]
const settled = () => new Promise((resolve) => setTimeout(resolve))

it('gives the server a copy of what waits, as the one message that it will be', async () => {
  const { book, id, send, answers, first } = await busy()
  expect(keepNext).not.toHaveBeenCalled()
  send('Two')
  send('Read @Plan.md')
  const [two, three] = waiting(book.get(id))
  await vi.waitFor(() => expect(keepNext).toHaveBeenCalledTimes(2))
  expect(told()).toMatchObject([
    first,
    {
      requestId: two.id,
      joined: [two.id, three.id],
      documentId: id,
      conversationId: two.conversationId,
      prompt: 'Two\n\nRead @Plan.md',
      autoIds: ['Plan.md'],
      after: first,
    },
  ])
  expect(told()[1].now).toBeTruthy()
  expect(told()[1]).not.toHaveProperty('text')

  // This page is there when the answer comes. The server deletes its copy then.
  answers[0]({ done: true, reply: 'Yes.' })
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
  expect(vi.mocked(run).mock.lastCall![0]).toMatchObject({
    requestId: two.id,
    joined: [two.id, three.id],
    prompt: 'Two\n\nRead @Plan.md',
  })
  expect(book.get(id).drafts.queue).toEqual([])
  send('Four')
  await vi.waitFor(() => expect(told()[0]).toBe(two.id))
  expect(dropNext).not.toHaveBeenCalled()
})

it('gives it also when nothing changes in what waits after the start', async () => {
  const { book, id, send, answers, failures } = await busy()
  answers[0]({ done: true, reply: 'Yes.' })
  await vi.waitFor(() => expect(book.get(id).running).toEqual([]))
  send('Two')
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
  send('Three')
  failures[1](new RunError('No.'))
  await vi.waitFor(() => expect(waiting(book.get(id))).toMatchObject([{ text: 'Three', held: true }]))
  await vi.waitFor(() => expect(dropNext).toHaveBeenCalledOnce())
  vi.mocked(keepNext).mockClear()

  vi.mocked(follow).mockReturnValueOnce(new Promise(() => {}))
  void book.goOn(id, book.get(id).failed[0])
  await vi.waitFor(() => expect(told()[1]).toMatchObject({ prompt: 'Three' }))
  expect(told()[0]).toBe(vi.mocked(run).mock.lastCall![0].requestId)
})

it('takes the copy back when nothing waits any more', async () => {
  const { book, id, send, first } = await busy()
  send('Two')
  await vi.waitFor(() => expect(keepNext).toHaveBeenCalledOnce())
  book.unqueue(id, waiting(book.get(id))[0].id)
  await vi.waitFor(() => expect(dropNext).toHaveBeenCalledExactlyOnceWith(first))
})

it('lets nothing go out after an answer that failed', async () => {
  const { book, id, send, failures, first } = await busy()
  send('Two')
  await vi.waitFor(() => expect(keepNext).toHaveBeenCalledOnce())
  failures[0](new Error('No.'))
  await vi.waitFor(() => expect(dropNext).toHaveBeenCalledExactlyOnceWith(first))
  expect(run).toHaveBeenCalledOnce()
  expect(waiting(book.get(id))).toHaveLength(1)
})

it('tries again after a lost connection, but not when the answer is already there', async () => {
  vi.useFakeTimers()
  const { send } = await busy()
  vi.mocked(keepNext)
    .mockRejectedValueOnce(new TypeError('Offline.'))
    .mockRejectedValueOnce(new ApiError('', 404))
  send('Two')
  await vi.advanceTimersByTimeAsync(20_000)
  vi.useRealTimers()
  expect(keepNext).toHaveBeenCalledTimes(2)
})

it('sends what the server did not have when it sent the others itself', async () => {
  const { book, id, send, answers } = await busy()
  send('Two')
  send('Three')
  send('Four')
  const [two, three, four] = waiting(book.get(id))
  vi.mocked(run).mockImplementationOnce(async (_request, _signal, watch) => {
    watch!.started!([two.id, three.id])
    expect(waiting(book.get(id))).toEqual([four])
    return undefined
  })
  answers[0]({ done: true, reply: 'Yes.' })
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  expect(vi.mocked(run).mock.lastCall![0]).toMatchObject({
    requestId: four.id,
    joined: [four.id],
    prompt: 'Four',
  })
})

it('knows after a reload which messages the server has sent', async () => {
  const { book, doc } = workspace()
  const message = { conversationId: 'c', text: 'Text' }
  const queue = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ ...message, id, held: true }))
  book.set(doc.id, { drafts: { ...book.get(doc.id).drafts, queue } })
  const at = '2026-12-26T10:00:00Z'
  vi.mocked(getConversations).mockResolvedValueOnce([
    { id: 'c', messages: [{ id: 'a-user', author: 'user', text: 'Text', at, joined: ['a', 'b'] }] },
  ])
  const info: RunInfo = {
    id: 'c',
    joined: ['c', 'd'],
    documentId: 'page',
    conversationId: 'c',
    prompt: '',
    at,
  }
  vi.mocked(getRuns).mockResolvedValueOnce([info])
  vi.mocked(follow).mockReturnValueOnce(new Promise(() => {}))
  await book.open(doc.id)
  // The last one waits for that answer, also when this page is closed again.
  expect(waiting(book.get(doc.id)).map(({ id }) => id)).toEqual(['e'])
  await vi.waitFor(() => expect(told()).toMatchObject(['c', { requestId: 'e', joined: ['e'] }]))
  await settled()
  expect(run).not.toHaveBeenCalled()
})
