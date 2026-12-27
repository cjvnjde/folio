// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import type { Vault } from '../sync/types'
import { render } from '../ui/testing'
import { LinkDialog } from './LinkDialog'

// jsdom has no modal dialogs.
vi.mock('../ui/Modal', () => ({ Modal: ({ children }: { children: ReactNode }) => children }))

const note = (path: string): Entry => ({ id: path, path, kind: 'note', revision: 1, size: 1, hash: '' })
const vault = { entries: [] as Entry[] } as Vault

it('names the notes that a link can mean, with the folder of each', async () => {
  const open = vi.fn(async () => true)
  const target = { path: 'Rome.md', anchor: 'Food', matches: [note('Trips/🏛️ Rome.md'), note('Rome.md')] }
  const { host } = render(<LinkDialog target={target} vault={vault} open={open} close={() => {}} />)
  const rows = [...host.querySelectorAll('button')]
  expect(rows.map((row) => row.textContent)).toEqual(['🏛️RomeTrips', 'Rome'])
  await act(async () => rows[0].click())
  expect(open).toHaveBeenCalledExactlyOnceWith('Trips/🏛️ Rome.md', { anchor: 'Food' })
})

it('offers a note by its name when there is none yet', () => {
  const target = { path: 'Trips/Rome.md', matches: [] }
  const { host } = render(<LinkDialog target={target} vault={vault} open={vi.fn()} close={() => {}} />)
  expect(host.textContent).toBe('Create Trips/Rome')
})
