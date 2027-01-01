// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runEvents } from './runStreams'

class FakeEvents extends EventTarget {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSED = 2
  static all: FakeEvents[] = []
  readyState = FakeEvents.CONNECTING
  onopen?: (event: Event) => void
  onerror?: (event: Event) => void
  constructor(readonly url: string) {
    super()
    FakeEvents.all.push(this)
  }
  close() {
    this.readyState = FakeEvents.CLOSED
  }
  open() {
    this.readyState = FakeEvents.OPEN
    this.onopen!(new Event('open'))
  }
  fail(readyState: number) {
    this.readyState = readyState
    this.onerror!(new Event('error'))
  }
  send(run: string, lastEventId: string, data = lastEventId) {
    this.dispatchEvent(new MessageEvent(run, { data, lastEventId }))
  }
}
const { all } = FakeEvents
const asked = () => decodeURIComponent(all.at(-1)!.url)
const open = () => all.filter(({ readyState }) => readyState !== FakeEvents.CLOSED)

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('EventSource', FakeEvents)
  all.length = 0
})
afterEach(() => vi.useRealTimers())

function follow(id: string, watching?: boolean) {
  const stream = runEvents(id, watching)
  const got: string[] = []
  const errors: number[] = []
  const opened = vi.fn()
  Object.assign(stream, {
    onmessage: ({ data }: MessageEvent<string>) => got.push(data),
    onerror: () => errors.push(stream.readyState),
    onopen: opened,
  })
  return { stream, got, errors, opened }
}

it('takes one connection for all runs, and replaces it without a gap', () => {
  const a = follow('a')
  const b = follow('b', true)
  vi.runAllTimers()
  expect(all).toHaveLength(1)
  expect(asked()).toBe('/api/ai/events?run=a&watch=b')
  all[0].open()
  expect(a.opened).toHaveBeenCalledOnce()
  all[0].send('a', 'x-1')
  all[0].send('b', 'y-1')

  const c = follow('c')
  vi.runAllTimers()
  expect(asked()).toBe('/api/ai/events?run=a,x-1&watch=b,y-1&run=c')
  // The first one goes on until the second is there, and nothing comes twice.
  all[0].send('a', 'x-2')
  expect(open()).toHaveLength(2)
  all[1].open()
  expect(open()).toEqual([all[1]])
  all[1].send('a', 'x-2')
  all[1].send('a', 'x-3')
  all[1].send('c', 'z-1')
  expect([a.got, b.got, c.got]).toEqual([['x-1', 'x-2', 'x-3'], ['y-1'], ['z-1']])

  a.stream.close()
  all[1].send('a', 'x-4')
  expect(a.got).toHaveLength(3)
  b.stream.close()
  expect(open()).toHaveLength(1)
  c.stream.close()
  expect(open()).toEqual([])
})

it('goes on after a lost connection, and with the events of a server that started again', () => {
  const { stream, got, errors, opened } = follow('a')
  vi.runAllTimers()
  all[0].open()
  all[0].send('a', 'x-5')
  all[0].fail(FakeEvents.CONNECTING)
  expect(errors).toEqual([FakeEvents.CONNECTING])
  expect(open()).toEqual([])
  vi.runAllTimers()
  expect(asked()).toBe('/api/ai/events?run=a,x-5')
  all[1].open()
  expect(opened).toHaveBeenCalledTimes(2)
  all[1].send('a', 'y-0')
  all[1].send('a', 'y-1')
  expect(got).toEqual(['x-5', 'y-0', 'y-1'])
  stream.close()
})

it('tells all of them when the server turns the connection down', () => {
  const a = follow('a')
  const b = follow('b')
  vi.runAllTimers()
  all[0].fail(FakeEvents.CLOSED)
  expect([a.errors, b.errors]).toEqual([[FakeEvents.CLOSED], [FakeEvents.CLOSED]])
  vi.runAllTimers()
  expect(all).toHaveLength(1)
  // Who tries again gets another one.
  const again = follow('a')
  vi.runAllTimers()
  expect(asked()).toBe('/api/ai/events?run=a')
  again.stream.close()
})

it('hands on that a run is gone, which has no ID', () => {
  const { stream, got } = follow('a')
  vi.runAllTimers()
  all[0].open()
  all[0].send('a', '', '{"gone":true}')
  expect(got).toEqual(['{"gone":true}'])
  stream.close()
})
