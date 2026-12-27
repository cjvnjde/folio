// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from '../ui/testing'
import type { Vault } from '../sync/types'
import { SyncAlert, SyncNews } from './Notices'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('tells a screen reader what lasts, and nothing that passes or is as usual', () => {
  const synced = { online: true, expired: false, error: '', status: 'Synced' }
  const { host, rerender } = render(<SyncNews vault={{ ...synced, status: 'Connecting' }} />)
  const after = (ms: number, change: Partial<typeof synced> = {}) => {
    rerender(<SyncNews vault={{ ...synced, ...change }} />)
    act(() => void vi.advanceTimersByTime(ms))
    return host.querySelector('[role="status"]')!.textContent
  }
  expect(after(5000)).toBe('')
  expect(after(1000, { online: false, status: 'Offline' })).toBe('')
  expect(after(5000)).toBe('')
  expect(after(5000, { online: false, status: 'Offline' })).toBe('Offline')
  expect(after(5000, { online: false, status: 'Offline · 1 pending' })).toBe('Offline')
  expect(after(5000, { status: 'Syncing' })).toBe('Offline')
  expect(after(5000)).toBe('Synced')
  // An alert says this one.
  expect(after(5000, { error: 'The server is full', status: 'Sync failed' })).toBe('')
  expect(after(5000)).toBe('Synced')
})

it('offers to export only what is not safe yet', () => {
  const alert = (incomplete: boolean) => {
    const vault = { error: 'Not enough space', incomplete } as Vault
    const { host } = render(<SyncAlert vault={vault} signIn={() => {}} open={async () => true} />)
    return host.textContent
  }
  expect(alert(false)).toContain('Export pending work')
  expect(alert(true).trim()).toBe('Not enough space')
})
