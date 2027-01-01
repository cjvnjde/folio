import { afterEach, expect, it, vi } from 'vitest'
import { Scheduler } from './scheduler'

afterEach(() => void vi.unstubAllGlobals())

it('never takes a pass that is ending for the one that is asked for', async () => {
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', new EventTarget())
  // A pass ends in several steps, and the request can come between any two of them.
  for (let steps = 0; steps < 12; steps++) {
    let edited = false
    let sent = false
    const nothing = () => {}
    const scheduler = new Scheduler({
      name: 'ending',
      run: async () => void (sent = edited),
      possible: () => true,
      failed: () => false,
      changed: nothing,
      asked: nothing,
      heard: nothing,
      looksChanged: nothing,
      stateChanged: nothing,
    })
    scheduler.start()
    const first = scheduler.sync()
    for (let i = 0; i < steps; i++) await Promise.resolve()
    edited = true
    await scheduler.sync()
    expect(sent, `after ${steps} steps`).toBe(true)
    await first
    scheduler.stop()
  }
})
