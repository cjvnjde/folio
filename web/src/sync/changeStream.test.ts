import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChangeStream } from './changeStream'
import { FakeEvents, freeze } from './testing'

const tabs: ChangeStream[] = []

function tab(name: string) {
  const heard: string[] = []
  const ended = vi.fn()
  const stream = new ChangeStream(
    name,
    (told, data) => heard.push(data === undefined ? told : `${told} ${data}`),
    ended,
  )
  tabs.push(stream)
  return { heard, ended, close: () => stream.close() }
}
const connections = () => FakeEvents.opened.filter(({ readyState }) => readyState !== FakeEvents.CLOSED)
const connected = (count: number) =>
  vi.waitFor(() => expect(FakeEvents.opened).toHaveLength(count), { interval: 2 })
const hears = (one: { heard: string[] }, ...told: string[]) =>
  vi.waitFor(() => expect(one.heard).toEqual(told), { interval: 2 })

beforeEach(() => {
  FakeEvents.opened = []
  vi.stubGlobal('EventSource', FakeEvents)
})
afterEach(() => {
  for (const stream of tabs.splice(0)) stream.close()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('tells all tabs what comes through one connection', async () => {
  const first = tab('one')
  await connected(1)
  // What came before a tab listened is lost to it, so it has to look for itself.
  const second = tab('one')
  await hears(second, 'open')
  FakeEvents.opened[0].message()
  FakeEvents.opened[0].send('canvas', { id: 'a' })
  FakeEvents.opened[0].fail()
  await hears(second, 'open', 'message', 'canvas {"id":"a"}', 'error')
  expect(first.heard).toEqual(second.heard.slice(1))
  expect(FakeEvents.opened).toHaveLength(1)
})

it('connects in another tab when the one with the connection closes', async () => {
  const first = tab('next')
  await connected(1)
  const second = tab('next')
  await hears(second, 'open')
  first.close()
  await connected(2)
  expect(connections()).toEqual([FakeEvents.opened[1]])
  FakeEvents.opened[1].message()
  await hears(second, 'open', 'message')
  expect(first.heard).toEqual([])
  expect(first.ended).not.toHaveBeenCalled()
})

it('takes the connection of a tab that the browser froze', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const asleep = freeze('frozen')
  const second = tab('frozen')
  await vi.advanceTimersByTimeAsync(6000)
  vi.useRealTimers()
  await connected(1)
  await expect(asleep).rejects.toThrow()
  FakeEvents.opened[0].message()
  await hears(second, 'message')
})

it('opens no connection when it closes while it takes that of a frozen tab', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  void freeze('closing').catch(() => {})
  const second = tab('closing')
  const request = navigator.locks.request.bind(navigator.locks) as (...of: unknown[]) => Promise<unknown>
  const steals = vi.spyOn(navigator.locks, 'request').mockImplementation(((...of: unknown[]) => {
    if ((of[1] as LockOptions).steal) second.close()
    return request(...of)
  }) as typeof navigator.locks.request)
  await vi.advanceTimersByTimeAsync(6000)
  vi.useRealTimers()
  await vi.waitFor(async () => expect((await navigator.locks.query()).held).toEqual([]))
  expect(steals.mock.calls.some(([, options]) => (options as LockOptions).steal)).toBe(true)
  steals.mockRestore()
  expect(connections()).toEqual([])
})

it('gives its connection up when another tab took it, and hears through that one', async () => {
  const first = tab('woken')
  await connected(1)
  const taken = navigator.locks.request('woken', { steal: true }, () => new Promise(() => {}))
  taken.catch(() => {})
  await vi.waitFor(() => expect(connections()).toEqual([]))
  const other = new BroadcastChannel('woken')
  other.postMessage({ told: 'message' })
  await hears(first, 'message')
  other.close()
})

it('leaves the next attempt to the page after the server refused it', async () => {
  const first = tab('refused')
  await connected(1)
  const second = tab('refused')
  await hears(second, 'open')
  FakeEvents.opened[0].fail(true)
  await connected(2)
  expect(first.ended).toHaveBeenCalledOnce()
  expect(second.ended).not.toHaveBeenCalled()
  FakeEvents.opened[1].fail(true)
  await vi.waitFor(() => expect(second.ended).toHaveBeenCalledOnce())
  expect(connections()).toEqual([])
})

it('connects in every tab where they cannot agree on one', async () => {
  vi.stubGlobal('navigator', {})
  const both = [tab('apart'), tab('apart')]
  await connected(2)
  FakeEvents.opened[0].message()
  expect(both.map(({ heard }) => heard)).toEqual([['message'], []])
})
