// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { allowCall, ApiError, runEvents, startRun, type RunEvent } from '../api'
import type { Question } from './Permission'
import { run } from './run'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  allowCall: vi.fn(),
  runEvents: vi.fn(),
  startRun: vi.fn(),
  stopRun: vi.fn(async () => {}),
}))
afterEach(() => vi.clearAllMocks())

/** A run that has started. `send` gives an event of the server to the browser. */
async function started() {
  const stream = { close: vi.fn() } as unknown as EventSource
  vi.mocked(startRun).mockResolvedValue({ id: 'r' })
  vi.mocked(runEvents).mockReturnValue(stream)
  const shown: { progress: string; question?: Question }[] = []
  const done = run({ requestId: 'r', text: '' } as Parameters<typeof run>[0], new AbortController().signal, {
    update: (value) => shown.push(value),
  })
  await vi.waitFor(() => expect(stream.onmessage).toBeTruthy())
  const send = (event: Partial<RunEvent>) =>
    stream.onmessage!({ data: JSON.stringify(event) } as MessageEvent<string>)
  return { done, send, shown, last: () => shown.at(-1)! }
}

it('gives the answer of the owner to the server and shows the question again if it got lost', async () => {
  const { done, send, last } = await started()
  const ask = { id: 'c1', server: 'Tracker', tool: 'create_issue', arguments: '{}' }
  send({ ask })
  expect(last().question).toMatchObject(ask)

  vi.mocked(allowCall).mockRejectedValueOnce(new Error('Offline.'))
  last().question!.answer(true)
  expect(last().question).toBeUndefined()
  await vi.waitFor(() => expect(last().question?.error).toBe('Offline.'))

  last().question!.answer(false)
  expect(vi.mocked(allowCall).mock.lastCall!.slice(0, 3)).toEqual(['r', 'c1', false])
  send({ progress: 'Thinking' })
  expect(last()).toMatchObject({ progress: 'Thinking' })
  expect(last().question).toBeUndefined()
  send({ done: true, reply: 'OK.' })
  expect(await done).toMatchObject({ reply: 'OK.' })
})

it('drops a question that nobody waits for any more', async () => {
  const { send, shown, last } = await started()
  send({ ask: { id: 'c1', server: 'Tracker', tool: 'create_issue', arguments: '{}' } })
  vi.mocked(allowCall).mockRejectedValueOnce(new ApiError('Gone', 404))
  last().question!.answer(true)
  const before = shown.length
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(shown).toHaveLength(before)
})
