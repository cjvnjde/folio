// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import type { Vault } from '../sync/types'
import { render } from '../ui/testing'
import { LinkDialog } from './LinkDialog'

// jsdom has no modal dialogs.
vi.mock('../ui/Modal', () => ({
  Modal: ({ title, children }: { title: string; children: ReactNode }) => (
    <div>
      <h2>{title}</h2>
      {children}
    </div>
  ),
}))

const note = (path: string, extra?: Partial<Entry>): Entry => ({
  id: extra?.id ?? path,
  path,
  kind: 'note',
  revision: 1,
  size: 1,
  hash: '',
  ...extra,
})

const makeVault = (overrides: Partial<Vault> = {}) =>
  ({
    entries: [] as Entry[],
    restore: vi.fn(async () => {}),
    create: vi.fn(async (path: string) => note(path, { id: 'created-id' })),
    read: vi.fn(),
    ...overrides,
  }) as unknown as Vault

it('names the notes that a link can mean, with the folder of each', async () => {
  const open = vi.fn(async () => true)
  const target = { path: 'Rome.md', anchor: 'Food', matches: [note('Trips/🏛️ Rome.md'), note('Rome.md')] }
  const { host } = render(<LinkDialog target={target} vault={makeVault()} open={open} close={() => {}} />)
  expect(host.querySelector('h2')?.textContent).toBe('Choose a destination')
  const rows = [...host.querySelectorAll('button')]
  expect(rows.map((row) => row.textContent)).toEqual(['🏛️RomeTrips', 'Rome'])
  await act(async () => rows[0].click())
  expect(open).toHaveBeenCalledExactlyOnceWith('Trips/🏛️ Rome.md', { anchor: 'Food' })
})

it('offers a note by its name when there is none yet', () => {
  const target = { path: 'Trips/Rome.md', matches: [] }
  const { host } = render(<LinkDialog target={target} vault={makeVault()} open={vi.fn()} close={() => {}} />)
  expect(host.querySelector('h2')?.textContent).toBe('Create linked note?')
  expect(host.querySelector('button')?.textContent).toBe('Create Trips/Rome')
})

it('offers to restore a trashed note and open it, or create a new one instead', async () => {
  const trashed = note('Trips/🏛️ Rome.md', {
    id: 'gone-1',
    deleted: true,
    deletedAt: new Date().toISOString(),
  })
  const vault = makeVault({ entries: [trashed] })
  const open = vi.fn(async () => true)
  const close = vi.fn()
  const target = { path: 'Trips/Rome.md', anchor: 'Food', matches: [], trashed: [trashed] }
  const { host } = render(<LinkDialog target={target} vault={vault} open={open} close={close} />)

  expect(host.querySelector('h2')?.textContent).toBe('Restore linked note?')
  expect(host.querySelector('.fn-result strong')?.textContent).toBe('Rome')
  expect(host.querySelector('.fn-result small')?.textContent).toBe('Trips · Deleted today')

  const buttons = [...host.querySelectorAll('button')]
  expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Create new instead', 'Restore'])
  expect(buttons[1].hasAttribute('data-focus')).toBe(true)

  await act(async () => buttons[1].click())
  expect(vault.restore).toHaveBeenCalledExactlyOnceWith('gone-1')
  expect(open).toHaveBeenCalledExactlyOnceWith('gone-1', { anchor: 'Food' })
  expect(close).not.toHaveBeenCalled()

  // Choosing "Create new instead" still creates a fresh note at the link path.
  await act(async () => buttons[0].click())
  expect(vault.create).toHaveBeenCalledExactlyOnceWith('Trips/Rome.md', 'note', '')
  expect(open).toHaveBeenLastCalledWith('created-id', { anchor: 'Food' })
})

it('closes the dialog when restoring succeeds but opening is unavailable offline', async () => {
  const trashed = note('Rome.md', { id: 'gone-1', deleted: true })
  const vault = makeVault({ entries: [trashed] })
  const open = vi.fn(async () => false)
  const close = vi.fn()
  const target = { path: 'Rome.md', matches: [], trashed: [trashed] }
  const { host } = render(<LinkDialog target={target} vault={vault} open={open} close={close} />)

  expect(host.querySelector('.fn-result small')?.textContent).toBe('In the trash')
  await act(async () => host.querySelector<HTMLButtonElement>('button.primary')!.click())
  expect(vault.restore).toHaveBeenCalledExactlyOnceWith('gone-1')
  expect(close).toHaveBeenCalledOnce()
})

it('offers to restore a trashed asset without suggesting to create a note', async () => {
  const trashed: Entry = {
    id: 'pdf-1',
    path: 'Trips/assets/Budget.pdf',
    kind: 'asset',
    revision: 1,
    size: 10,
    hash: '',
    deleted: true,
    deletedAt: new Date().toISOString(),
  }
  const vault = makeVault({ entries: [trashed] })
  const open = vi.fn(async () => true)
  const target = { path: 'Trips/assets/Budget.pdf.md', matches: [], trashed: [trashed] }
  const { host } = render(<LinkDialog target={target} vault={vault} open={open} close={() => {}} />)

  expect(host.querySelector('h2')?.textContent).toBe('Restore linked file?')
  const buttons = [...host.querySelectorAll('button')]
  expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Restore'])
  await act(async () => buttons[0].click())
  expect(vault.restore).toHaveBeenCalledExactlyOnceWith('pdf-1')
  expect(open).toHaveBeenCalledExactlyOnceWith('pdf-1', { anchor: undefined })
})

it('lists multiple matching trashed notes and restores the chosen one', async () => {
  const now = new Date()
  // Keep both timestamps on the same local day when near midnight.
  const firstAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 11, 30).toISOString()
  const secondAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 15).toISOString()
  const first = note('Trips/Rome.md', { id: 'newer', deleted: true, deletedAt: firstAt })
  const second = note('Trips/Rome.md', { id: 'older', deleted: true, deletedAt: secondAt })
  const vault = makeVault({ entries: [first, second] })
  const open = vi.fn(async () => true)
  const target = { path: 'Notes/Rome.md', anchor: 'Map', matches: [], trashed: [first, second] }
  const { host } = render(<LinkDialog target={target} vault={vault} open={open} close={() => {}} />)

  expect(host.querySelector('h2')?.textContent).toBe('Restore linked note?')
  expect(host.querySelector('p.muted')?.textContent).toBe('2 matching notes are in the trash.')
  const times = [...host.querySelectorAll('.fn-result time')].map((el) => el.textContent)
  expect(times[0]).not.toBe(times[1])

  const buttons = [...host.querySelectorAll('button')]
  expect(buttons.map((b) => b.textContent?.trim())).toEqual([
    'Restore',
    'Restore',
    'Create Notes/Rome instead',
  ])
  expect(buttons[0].hasAttribute('data-focus')).toBe(true)

  await act(async () => buttons[1].click())
  expect(vault.restore).toHaveBeenCalledExactlyOnceWith('older')
  expect(open).toHaveBeenCalledExactlyOnceWith('older', { anchor: 'Map' })
})

it('reports an error when restoring fails', async () => {
  const trashed = note('Rome.md', { id: 'gone-1', deleted: true })
  const vault = makeVault({
    entries: [trashed],
    restore: vi.fn(async () => {
      throw new Error('Could not restore')
    }),
  })
  const open = vi.fn(async () => true)
  const close = vi.fn()
  const target = { path: 'Rome.md', matches: [], trashed: [trashed] }
  const { host } = render(<LinkDialog target={target} vault={vault} open={open} close={close} />)

  await act(async () => host.querySelector<HTMLButtonElement>('button.primary')!.click())
  expect(host.querySelector('[role=alert]')?.textContent).toBe('Could not restore')
  expect(open).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
})
