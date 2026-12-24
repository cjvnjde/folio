import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inTurn } from './inTurn'
import { deferred, freeze } from './testing'

const signal = new AbortController().signal
const alive = async () => {}
const turn = (name: string) => ({ name, signal, alive })
/** Lets messages between tabs arrive, which takes real time, however short. */
async function delivered() {
  for (let hop = 0; hop < 3; hop++) {
    const { port1, port2 } = new MessageChannel()
    await new Promise((done) => {
      port1.onmessage = done
      port2.postMessage('')
    })
    port1.close()
  }
}
async function pass(seconds: number) {
  for (let n = 0; n < seconds; n++) {
    await vi.advanceTimersByTimeAsync(1000)
    await delivered()
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

it('waits for a tab that is at work, however long that takes', async () => {
  const upload = deferred<string>()
  const order: string[] = []
  const first = inTurn(turn('long'), async () => {
    order.push(await upload.promise)
    return 1
  })
  const second = inTurn(turn('long'), async () => order.push('second'))
  await pass(150)
  expect(order).toEqual([])
  upload.resolve('first')
  expect(await first).toBe(1)
  await second
  expect(order).toEqual(['first', 'second'])
})

it('takes the turn of a frozen tab, and all who wait behind it still go one by one', async () => {
  const asleep = freeze('frozen')
  let active = 0
  const beside: number[] = []
  const work = async () => {
    beside.push(active++)
    await delivered()
    active--
    return 'done'
  }
  const waiting = Promise.all([1, 2, 3].map(() => inTurn(turn('frozen'), work)))
  await pass(8)
  expect(await waiting).toEqual(['done', 'done', 'done'])
  expect(beside).toEqual([0, 0, 0])
  await expect(asleep).rejects.toThrow()
})

it('takes the turn of a tab that runs but gets no answer from its storage', async () => {
  const woken = deferred<void>()
  let looked = true
  const storage = { ...turn('hidden'), alive: async () => (looked ? undefined : woken.promise) }
  const hidden = inTurn(storage, () => woken.promise.then(() => 'late'))
  await delivered()
  const work = vi.fn(async () => {})
  const first = inTurn(turn('hidden'), work)
  await pass(20)
  expect(work).not.toHaveBeenCalled()

  looked = false
  await pass(12)
  expect(work).toHaveBeenCalledOnce()
  await first

  // It doesn't ask for the lock again before it can use it.
  const again = vi.fn(async () => {})
  const next = inTurn(storage, again)
  await delivered()
  expect((await navigator.locks.query()).held).toEqual([])
  woken.resolve()
  expect(await hidden).toBe('late')
  await next
  expect(again).toHaveBeenCalledOnce()
})

it('lets work go on that lost its turn, and reports how it ended', async () => {
  const wake = deferred<void>()
  const robbed = inTurn(turn('robbed'), () => wake.promise.then(() => 'late'))
  const failing = deferred<void>()
  await delivered()
  const thief = navigator.locks.request('robbed', { steal: true }, () => failing.promise)
  await delivered()
  wake.resolve()
  expect(await robbed).toBe('late')
  failing.resolve()
  await thief

  const failed = inTurn(turn('robbed'), () => Promise.reject(new Error('Offline')))
  await expect(failed).rejects.toThrow('Offline')
})

it('leaves the work out while another tab is at it', async () => {
  const done = deferred<void>()
  const first = inTurn(turn('once'), () => done.promise)
  await delivered()
  const work = vi.fn(async () => {})
  // Without any time passing.
  await inTurn({ ...turn('once'), wait: false }, work)
  expect(work).not.toHaveBeenCalled()
  done.resolve()
  await first
  await inTurn({ ...turn('once'), wait: false }, work)
  expect(work).toHaveBeenCalledOnce()
})

it('stops waiting when the page does', async () => {
  void freeze('left')
  const page = new AbortController()
  const work = vi.fn(async () => {})
  const waiting = inTurn({ ...turn('left'), signal: page.signal }, work)
  page.abort()
  await expect(waiting).rejects.toThrow()
  await pass(20)
  expect(work).not.toHaveBeenCalled()
})
