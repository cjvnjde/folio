import { beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../api'
import { Health, statusLabel } from './health'

const idle = {
  trusted: true,
  unsaved: false,
  pending: 0,
  blocked: false,
  syncing: false,
  failed: false,
  full: false,
}
let health: Health

beforeEach(() => {
  vi.stubGlobal('navigator', { onLine: true })
  health = new Health(() => {})
  health.loading = false
  health.checked = true
})

it('puts lost edits before the state of the connection', () => {
  expect(statusLabel(health, idle)).toBe('Synced')
  health.failed(new TypeError('Failed to fetch'))
  expect(statusLabel(health, { ...idle, pending: 2 })).toBe('Offline · 2 pending')
  health.notSaved(new DOMException('Full', 'QuotaExceededError'))
  expect(statusLabel(health, idle)).toBe('Storage full')
  health.saved()
  health.reached()
  expect(statusLabel(health, idle)).toBe('Synced')
})

it('tells a server that is away from one that refuses', () => {
  health.failed(new ApiError('Bad gateway', 502))
  expect(health).toMatchObject({ online: false, expired: false, error: '' })
  health.reached()
  health.failed(new ApiError('Sign in', 401))
  expect(health).toMatchObject({ online: true, expired: true, error: '' })
  health.reached()
  health.failed(new ApiError('Broken', 500))
  expect(health).toMatchObject({ online: true, expired: false, error: 'Broken' })
})

it('lets a sync pass find out whether the server is away when something else can’t reach it', () => {
  const check = vi.fn()
  health = new Health(() => {}, check)
  health.missed(new ApiError('Broken', 500))
  expect(check).not.toHaveBeenCalled()
  expect(health.error).toBe('')
  health.missed(new TypeError('Failed to fetch'))
  health.missed(new TypeError('Failed to fetch'))
  expect(health.online).toBe(false)
  expect(check).toHaveBeenCalledTimes(1)
  // A pass that fails must not start the next one by itself: it waits longer each time.
  health.reached()
  health.failed(new TypeError('Failed to fetch'))
  expect(check).toHaveBeenCalledTimes(1)
})
