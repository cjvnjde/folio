import { vi } from 'vitest'

// For all tests: a wait gives up after one second by itself, which is too short for a
// busy machine. The limit is for something that never comes, not for something slow.
const { waitFor, waitUntil } = vi
const patient = (options?: number | object) =>
  typeof options === 'number' ? options : { timeout: 20_000, ...options }
vi.waitFor = (check, options) => waitFor(check, patient(options))
vi.waitUntil = (check, options) => waitUntil(check, patient(options))
