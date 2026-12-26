// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import type { Vault } from '../sync/types'
import { render, type } from '../ui/testing'
import { organize } from './tree'
import { TrashDialog } from './TrashDialog'

// jsdom has no modal dialogs.
vi.mock('../ui/Modal', () => ({ Modal: ({ children }: { children: ReactNode }) => children }))

const gone = (path: string, deletedAt = '2026-03-01T12:00:00Z'): Entry => ({
  id: path,
  path,
  kind: 'note',
  revision: 1,
  size: 1,
  hash: '',
  deleted: true,
  deletedAt,
})
function show(entries: Entry[]) {
  const vault = { entries, online: true } as Vault
  const { host } = render(<TrashDialog tree={organize(entries, '')} vault={vault} close={() => {}} />)
  return {
    host,
    rows: () => [...host.querySelectorAll('.fn-result > div')].map((row) => row.textContent),
  }
}

beforeEach(() => void vi.useFakeTimers({ now: new Date('2026-03-03T12:00:00Z') }))
afterEach(() => vi.useRealTimers())

it('says when something was deleted', () => {
  const { host, rows } = show([gone('Trips/Rome.md', '2026-03-02T12:00:00Z'), gone('Old.md', undefined)])
  expect(rows()[0]).toBe('RomeTrips · Yesterday')
  expect(host.querySelector('input')).toBeNull()
})

it('finds one of many by the words in its path', () => {
  const { host, rows } = show([
    gone('Trips/Rome.md'),
    ...Array.from({ length: 10 }, (_, i) => gone(`${i}.md`)),
  ])
  type(host.querySelector('input')!, 'rome trip')
  expect(rows()).toHaveLength(1)
  type(host.querySelector('input')!, 'paris')
  expect(host.textContent).toContain('No matches')
})

it('finds a name with its accents in another form', () => {
  const { host, rows } = show([
    gone('Zu\u0308rich.md'),
    ...Array.from({ length: 10 }, (_, i) => gone(`${i}.md`)),
  ])
  type(host.querySelector('input')!, 'z\u00fcri')
  expect(rows()).toHaveLength(1)
  expect(host.querySelector('mark')?.textContent).toBe('Z\u00fcri')
})
