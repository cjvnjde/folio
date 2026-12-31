// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Vault } from '../sync/types'
import { render } from '../ui/testing'
import { SyncButton } from './SyncButton'

const vault = {
  status: 'Synced',
  online: true,
  pending: 0,
  expired: false,
  error: '',
  flush: vi.fn(async () => {}),
  sync: vi.fn(async () => {}),
} as unknown as Vault
const shown = (change: Partial<Vault> = {}, onError: (message: string) => void = () => {}) => (
  <SyncButton vault={{ ...vault, ...change }} onError={onError} />
)

beforeEach(() => {
  vi.clearAllMocks()
})

it('stays hidden during normal online saves and edits', () => {
  const { host, rerender } = render(shown())
  expect(host.querySelector('button')).toBeNull()
  for (const status of ['Saving locally', 'Saved on device', 'Syncing', 'Synced']) {
    rerender(shown({ status, pending: status === 'Synced' ? 0 : 1 }))
    expect(host.querySelector('button')).toBeNull()
  }
})

it('shows when offline, stays visible while catching up after reconnect, and hides once synced', async () => {
  const flush = vi.fn(async () => {})
  const sync = vi.fn(async () => {})
  const { host, rerender } = render(
    shown({ status: 'Offline · 3 pending', online: false, pending: 3, flush, sync }),
  )
  const btn = host.querySelector('button')!
  expect(btn.classList.contains('is-alert')).toBe(false)
  expect(btn.textContent).toBe('Offline · 3 pendingRetry')
  expect(btn.ariaLabel).toBe('Offline · 3 pending · Save and sync now')

  await act(async () => btn.click())
  expect(flush).toHaveBeenCalledOnce()
  expect(sync).toHaveBeenCalledOnce()

  // Reconnecting keeps the bar in place while queued offline changes finish syncing.
  rerender(shown({ status: 'Syncing', online: true, pending: 3 }))
  expect(host.querySelector('.lucide-refresh-cw.spinner')).not.toBeNull()
  expect(host.querySelector('button')!.textContent).toBe('Syncing')

  // Once caught up, the bar disappears again.
  rerender(shown({ status: 'Synced', online: true, pending: 0 }))
  expect(host.querySelector('button')).toBeNull()
})

it('shows alert styling on sync errors and forwards click failures to onError', async () => {
  const onError = vi.fn()
  const sync = vi.fn(async () => {
    throw new Error('Server busy')
  })
  const { host } = render(
    shown({ status: 'Sync failed', online: true, error: 'Server busy', pending: 2, sync }, onError),
  )
  const alertBtn = host.querySelector('button')!
  expect(alertBtn.classList.contains('is-alert')).toBe(true)
  expect(alertBtn.title).toBe('Server busy')
  expect(alertBtn.textContent).toBe('Sync failedRetry')

  await act(async () => alertBtn.click())
  expect(onError).toHaveBeenCalledExactlyOnceWith('Server busy')
})
