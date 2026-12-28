import { afterAll, vi } from 'vitest'

// For all tests: a wait gives up after one second by itself, which is too short for a
// busy machine. The limit is for something that never comes, not for something slow.
const { waitFor, waitUntil } = vi
const patient = (options?: number | object) =>
  typeof options === 'number' ? options : { timeout: 20_000, ...options }
vi.waitFor = (check, options) => waitFor(check, patient(options))
vi.waitUntil = (check, options) => waitUntil(check, patient(options))

// An editor reports a change of the focus 10 ms later, even one that is gone by then: closing
// it takes the focus away. The page has to be there until the last one has.
const { setTimeout } = globalThis
if (typeof document !== 'undefined') afterAll(() => new Promise((resolve) => setTimeout(resolve, 20)))
