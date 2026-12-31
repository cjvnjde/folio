// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import {
  allowCall,
  answerQuestion,
  ApiError,
  claimChanges,
  getRuns,
  runEvents,
  seeRun,
  startRun,
  stopRun,
  type Activity,
  type RunEvent,
  type StepStatus,
} from '../../api'
import type { Pending } from '../state/pageState'
import type { AskedPermission } from '../answer/Permission'
import type { AskedOwner } from '../answer/Question'
import { left } from '../../lib/left'
import { claim, run, savedByServer } from './run'

vi.mock('../../api', async (original) => ({
  ...(await original<typeof import('../../api')>()),
  allowCall: vi.fn(),
  answerQuestion: vi.fn(async () => {}),
  claimChanges: vi.fn(async () => ({})),
  getRuns: vi.fn(async () => []),
  runEvents: vi.fn(),
  seeRun: vi.fn(async () => {}),
  startRun: vi.fn(),
  stopRun: vi.fn(async () => {}),
}))
afterEach(() => vi.clearAllMocks())

/** A run that has started. `send` gives an event of the server to the browser. */
async function started() {
  const streams: EventSource[] = []
  vi.mocked(startRun).mockResolvedValue({ id: 'r' })
  vi.mocked(runEvents).mockImplementation(() => {
    streams.push({ close: vi.fn() } as unknown as EventSource)
    return streams.at(-1)!
  })
  const shown: { stream: string; progress: string; question?: Pending['question']; activity?: Activity[] }[] =
    []
  const controller = new AbortController()
  const done = run({ requestId: 'r', text: '' } as Parameters<typeof run>[0], controller.signal, {
    update: (value) => shown.push(value),
  })
  done.catch(() => {})
  await vi.waitFor(() => expect(streams[0]?.onmessage).toBeTruthy())
  const send = (event: Partial<RunEvent>) =>
    streams.at(-1)!.onmessage!({ data: JSON.stringify(event) } as MessageEvent<string>)
  /** The server turns the stream down, as a proxy does while the server starts again. */
  const refuse = () => {
    Object.assign(streams.at(-1)!, { readyState: EventSource.CLOSED })
    streams.at(-1)!.onerror!(new Event('error'))
  }
  const last = () => shown.at(-1)!
  const permission = () => last().question as AskedPermission
  const asked = () => last().question as AskedOwner
  return { done, send, shown, streams, refuse, controller, last, permission, asked }
}
// jsdom has no event streams.
vi.stubGlobal('EventSource', { CONNECTING: 0, OPEN: 1, CLOSED: 2 })

it('only watches what the server has sent itself', async () => {
  const sent = ['r', 's']
  vi.mocked(startRun).mockResolvedValue({ id: 'r', sent })
  const stream = { close: vi.fn() } as unknown as EventSource
  vi.mocked(runEvents).mockReturnValue(stream)
  vi.mocked(claimChanges).mockResolvedValueOnce({ outcome: 'skipped', error: 'Page.md is gone.' })
  const begun = vi.fn()
  const unmade = vi.fn()
  const { signal } = new AbortController()
  const request = { requestId: 'r', text: '' } as Parameters<typeof run>[0]
  const done = run(request, signal, { started: begun, unmade })
  await vi.waitFor(() => expect(stream.onmessage).toBeTruthy())
  expect(begun).toHaveBeenCalledWith(sent)
  expect(runEvents).toHaveBeenCalledWith('r', true)
  stream.onmessage!({ data: JSON.stringify({ done: true, reply: 'Yes.' }) } as MessageEvent<string>)
  expect(await done).toBeUndefined()
  expect(vi.mocked(claimChanges).mock.lastCall!.slice(0, 2)).toEqual(['r', { watching: true }])
  expect(unmade).toHaveBeenCalledWith('Page.md is gone.')
})

it('tells that the owner sees the end, but only when somebody is there', async () => {
  const first = await started()
  first.send({ delta: 'Yes' })
  expect(seeRun).not.toHaveBeenCalled()
  first.send({ done: true, reply: 'Yes.' })
  await first.done
  expect(seeRun).toHaveBeenCalledExactlyOnceWith('r')
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const second = await started()
  second.send({ done: true, reply: 'Yes.' })
  await second.done
  hidden.mockRestore()
  // The page shows, but nobody touched anything for a while.
  const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * 60_000)
  const third = await started()
  third.send({ done: true, reply: 'Yes.' })
  await third.done
  later.mockRestore()
  expect(seeRun).toHaveBeenCalledOnce()
})

it('gives the answer of the owner to the server and shows the question again if it got lost', async () => {
  const { done, send, last, permission } = await started()
  const ask = { id: 'c1', server: 'Tracker', tool: 'create_issue', arguments: '{}' }
  send({ ask })
  expect(last().question).toMatchObject(ask)

  vi.mocked(allowCall).mockRejectedValueOnce(new Error('Offline.'))
  permission().answer(true)
  expect(last().question).toBeUndefined()
  await vi.waitFor(() => expect(last().question?.error).toBe('Offline.'))

  permission().answer(false)
  expect(vi.mocked(allowCall).mock.lastCall!.slice(0, 3)).toEqual(['r', 'c1', false])
  send({ progress: 'Thinking' })
  expect(last()).toMatchObject({ progress: 'Thinking' })
  expect(last().question).toBeUndefined()
  send({ done: true, reply: 'OK.' })
  expect(await done).toMatchObject({ reply: 'OK.' })
})

it('drops a question that nobody waits for any more', async () => {
  const { send, shown, permission } = await started()
  send({ ask: { id: 'c1', server: 'Tracker', tool: 'create_issue', arguments: '{}' } })
  vi.mocked(allowCall).mockRejectedValueOnce(new ApiError('Gone', 404))
  permission().answer(true)
  const before = shown.length
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(shown).toHaveLength(before)
})

it('keeps a question until the run goes on, and says whether an answer got there', async () => {
  const { send, last, asked, streams } = await started()
  const question = { id: 'q1', question: 'Which color?', view: '<p>x' }
  send({ question })
  expect(seeRun).toHaveBeenCalledExactlyOnceWith('r')
  vi.mocked(answerQuestion).mockRejectedValueOnce(new Error('Offline.'))
  expect(await asked().answer({ words: 'Blue' })).toBe(false)
  expect(asked()).toMatchObject({ ...question, error: 'Offline.' })
  // What the owner has set in it is not lost with the connection.
  vi.useFakeTimers()
  Object.assign(streams[0], { readyState: EventSource.CONNECTING })
  streams[0].onerror!(new Event('error'))
  await vi.advanceTimersByTimeAsync(6000)
  vi.useRealTimers()
  expect(last()).toMatchObject({ progress: 'Waiting for the connection…', question })
  streams[0].onopen!(new Event('open'))

  expect(await asked().answer({ set: '3 nights' })).toBe(true)
  expect(vi.mocked(answerQuestion).mock.lastCall!.slice(0, 3)).toEqual(['r', 'q1', { set: '3 nights' }])
  expect(asked()).toMatchObject(question)
  const late = asked()
  const did = { kind: 'question', text: 'Asked', query: 'Which color?', note: '3 nights' } as const
  send({ did })
  expect(last()).toEqual({ stream: '', progress: '', activity: [did] })
  // Nor does an answer that fails late bring it back.
  vi.mocked(answerQuestion).mockRejectedValueOnce(new Error('Offline.'))
  expect(await late.answer({ decide: true })).toBe(false)
  expect(last().question).toBeUndefined()
})

it('drops a question that was answered on another device', async () => {
  const { send, last, asked } = await started()
  send({ question: { id: 'q1', question: 'Which color?', choices: [{ label: 'Blue' }, { label: 'Red' }] } })
  vi.mocked(answerQuestion).mockRejectedValueOnce(new ApiError('Gone', 404))
  expect(await asked().answer({ chosen: ['Red'] })).toBe(false)
  expect(last().question).toBeUndefined()
})

it('says nothing more once the run has ended, also when an answer fails late', async () => {
  const { done, send, shown, permission } = await started()
  send({ ask: { id: 'c1', server: 'Tracker', tool: 'create_issue', arguments: '{}' } })
  let fail = (_: Error) => {}
  vi.mocked(allowCall).mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
  permission().answer(true)
  send({ done: true, reply: 'OK.' })
  await done
  const before = shown.length
  fail(new TypeError('Failed to fetch'))
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(shown).toHaveLength(before)
})

it('goes on when the server started again', async () => {
  const { done, send, streams, refuse, last } = await started()
  send({ did: { kind: 'read', text: 'Read', path: 'A.md' } })
  send({ delta: 'Half' })
  const known = [{ id: 'r', prompt: '', at: '' }]
  vi.mocked(getRuns).mockRejectedValueOnce(new ApiError('Bad gateway', 502)).mockResolvedValueOnce(known)
  refuse()
  await vi.waitFor(() => expect(streams).toHaveLength(2), 3000)
  refuse()
  await vi.waitFor(() => expect(streams).toHaveLength(3), 4000)
  // All of it comes again, so nothing is there twice.
  const did = { kind: 'web' as const, text: 'Read', url: 'https://example.org' }
  send({ did })
  send({ delta: 'Whole' })
  await vi.waitFor(() => expect(last()).toMatchObject({ stream: 'Whole', activity: [did] }))
  send({ restarted: true })
  send({ delta: 'New' })
  send({ done: true })
  expect(await done).toMatchObject({ reply: 'New' })
  expect(startRun).toHaveBeenCalledOnce()
  expect(stopRun).not.toHaveBeenCalled()
}, 9000)

it('shows what the assistant did at once, and keeps the line about what it does', async () => {
  const { done, send, last } = await started()
  const read = { kind: 'web' as const, text: 'Read', url: 'https://example.org' }
  send({ progress: 'Reading 2 sources…' })
  send({ did: read })
  expect(last()).toMatchObject({ progress: 'Reading 2 sources…', activity: [read] })
  send({ done: true })
  await done
})

it('shows the newest plan before everything else', async () => {
  const { done, send, last } = await started()
  const plan = (status: StepStatus) => ({
    kind: 'plan' as const,
    text: 'Plan',
    steps: [{ step: 'Find films', status }],
  })
  const read = { kind: 'read' as const, text: 'Read', path: 'A.md' }
  send({ did: read })
  send({ did: plan('in_progress') })
  send({ did: plan('completed') })
  send({ progress: 'Reading…' })
  expect(last()).toMatchObject({ activity: [plan('completed'), read] })
  send({ done: true })
  await done
})

it('keeps the finished answer while Folio checks it, but no text before another step', async () => {
  const { done, send, shown, last } = await started()
  send({ delta: 'First I look.' })
  await vi.waitFor(() => expect(last()).toMatchObject({ stream: 'First I look.' }))
  send({ progress: 'Reading…' })
  expect(last()).toMatchObject({ stream: '', progress: 'Reading…' })
  send({ delta: 'The ' })
  send({ delta: 'answer' })
  // Also the end of it, which has not been drawn yet.
  send({ progress: 'Checking the sources…', answered: true })
  expect(last()).toMatchObject({ stream: 'The answer', progress: 'Checking the sources…' })
  const { length } = shown
  await new Promise((resolve) => setTimeout(resolve, 80))
  expect(shown).toHaveLength(length)
  send({ done: true })
  expect(await done).toMatchObject({ reply: 'The answer' })
})

it('gives nothing when the run ended meanwhile, and the server no longer knows it', async () => {
  const { done, streams, refuse } = await started()
  refuse()
  // Its events are there for a while after it left the list.
  await vi.waitFor(() => expect(streams).toHaveLength(2))
  refuse()
  expect(await done).toBeUndefined()
})

it('stops the run for the owner, but not for a page that is closed', async () => {
  const closed = await started()
  closed.controller.abort(left)
  await expect(closed.done).rejects.toBe(left)
  expect(stopRun).not.toHaveBeenCalled()

  const stopped = await started()
  stopped.controller.abort()
  await expect(stopped.done).rejects.toThrow()
  expect(vi.mocked(stopRun).mock.lastCall![0]).toBe('r')
})

it('leaves a failed run on the server, so that it can go on', async () => {
  const { done, send } = await started()
  send({ done: true, error: 'Too long.' })
  await expect(done).rejects.toThrow('Too long.')
  expect(stopRun).not.toHaveBeenCalled()
})

it('shows a question again once the connection is back', async () => {
  const { send, last, streams } = await started()
  vi.useFakeTimers()
  send({ ask: { id: 'c1', server: 'Tracker', tool: 'create_issue', arguments: '{}' } })
  const [stream] = streams
  Object.assign(stream, { readyState: EventSource.CONNECTING })
  stream.onerror!(new Event('error'))
  await vi.advanceTimersByTimeAsync(6000)
  expect(last()).toMatchObject({ progress: 'Waiting for the connection…' })
  stream.onopen!(new Event('open'))
  vi.useRealTimers()
  expect(last()).toMatchObject({ progress: '', question: { id: 'c1' } })
})

it('keeps the answer so far while the connection is away', async () => {
  const { send, last, streams } = await started()
  vi.useFakeTimers()
  send({ delta: 'Half of it' })
  await vi.advanceTimersByTimeAsync(60)
  const [stream] = streams
  Object.assign(stream, { readyState: EventSource.CONNECTING })
  stream.onerror!(new Event('error'))
  await vi.advanceTimersByTimeAsync(6000)
  expect(last()).toMatchObject({ stream: 'Half of it', progress: 'Waiting for the connection…' })
  stream.onopen!(new Event('open'))
  vi.useRealTimers()
  expect(last()).toMatchObject({ stream: 'Half of it', progress: '' })
})

it('builds nothing up again before the eyes of the owner after a restart of the server', async () => {
  const { send, shown, last, streams, refuse } = await started()
  const plan = {
    kind: 'plan' as const,
    text: 'Plan',
    steps: [{ step: 'Find films', status: 'pending' as const }],
  }
  const read = { kind: 'read' as const, text: 'Read', path: 'A.md' }
  const all = [{ progress: 'Planning…' }, { did: plan }, { progress: 'Reading…' }, { did: read }]
  for (const event of all) send(event)
  const before = last()
  expect(before).toMatchObject({ progress: 'Reading…', activity: [plan, read] })
  vi.mocked(getRuns).mockResolvedValueOnce([{ id: 'r', prompt: '', at: '' }])
  refuse()
  await vi.waitFor(() => expect(streams).toHaveLength(2), 3000)
  shown.length = 0
  for (const event of all) send(event)
  expect(shown).toEqual([])
  await vi.waitFor(() => expect(shown).toEqual([before]))
  send({ progress: 'Writing it down…' })
  expect(last()).toMatchObject({ progress: 'Writing it down…', activity: [plan, read] })
})

it('tells the server also of a stop while it asks who saves the changes', async () => {
  vi.mocked(claimChanges).mockReturnValueOnce(new Promise(() => {}))
  const controller = new AbortController()
  const claimed = claim('r', { by: 'me' }, controller.signal)
  controller.abort()
  await expect(claimed).rejects.toBe(controller.signal.reason)
  expect(vi.mocked(stopRun).mock.lastCall?.[0]).toBe('r')

  // Also while it waits for the server to save them.
  vi.mocked(stopRun).mockClear()
  vi.mocked(claimChanges).mockRejectedValueOnce(new Error('aborted'))
  await expect(savedByServer('s', AbortSignal.abort())).rejects.toThrow()
  expect(vi.mocked(stopRun).mock.lastCall?.[0]).toBe('s')

  // Only another page of Folio took the place of this one. The answer goes on.
  vi.mocked(stopRun).mockClear()
  await expect(claim('r', { by: 'me' }, AbortSignal.abort(left))).rejects.toBe(left)
  expect(stopRun).not.toHaveBeenCalled()
})
