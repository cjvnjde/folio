// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Vault } from '../sync/types'
import { render } from '../ui/testing'
import { SyncButton } from './SyncButton'

const vault = { status: 'Synced', online: true, pending: 0 } as Vault
const shown = (change: Partial<Vault> = {}) => (
  <SyncButton vault={{ ...vault, ...change }} onError={() => {}} />
)
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms))

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('shows the status, without those that pass in a moment', () => {
  const { host, rerender } = render(shown())
  const words = () => host.querySelector('.fn-state')!.textContent
  const quiet = host.querySelector('button')!.outerHTML
  expect(words()).toBe('Synced')
  for (const status of ['Saving locally', 'Syncing', 'Synced', 'Saving locally']) {
    rerender(shown({ status, pending: status === 'Synced' ? 0 : 1 }))
    wait(150)
    expect(host.querySelector('button')!.outerHTML).toBe(quiet)
  }
  wait(250)
  expect(words()).toBe('Saving locally')
  rerender(shown({ status: 'Syncing', pending: 1 }))
  wait(400)
  expect(host.querySelector('.lucide-refresh-cw')).not.toBeNull()
})

it('counts what waits for the server on the cloud', () => {
  const { host, rerender } = render(shown({ status: 'Offline · 3 pending', online: false, pending: 3 }))
  expect(host.textContent).toBe('3Offline')
  expect(host.querySelector('button')!.ariaLabel).toBe('Offline · 3 pending · Save and sync now')
  rerender(shown({ status: 'Offline · 120 pending', online: false, pending: 120 }))
  expect(host.querySelector('small')!.textContent).toBe('99+')
  rerender(shown({ status: 'Syncing', pending: 120 }))
  expect(host.querySelector('small')).toBeNull()
})
