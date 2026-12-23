// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import type { Session } from '../session/session'
import type { Vault } from '../sync/types'
import { render } from '../ui/testing'
import Navigation from './Navigation'

const drawn = vi.hoisted(() => vi.fn())
vi.mock('../icons/pageIcons', () => ({ pageImage: (_: unknown, entry: Entry) => drawn(entry.path) }))

const note = (path: string): Entry => ({ id: path, path, kind: 'note', revision: 1, size: 1, hash: '' })
const session = { vaultId: 'v', ownerId: 'o', deviceId: 'd', vaultName: 'Notes', assets: '' } as Session
const calls = {
  create: vi.fn<Vault['create']>(async (path) => note(path)),
  read: vi.fn(),
  assetURL: vi.fn(),
}
const vault = {
  ...calls,
  entries: [note('A.md')],
  status: 'Synced',
  pending: 0,
  online: true,
} as unknown as Vault

const navigation = (vault: Vault, props: { onOpen?: (id: string) => void } = {}) => (
  <Navigation
    session={session}
    vault={vault}
    active="A.md"
    onOpen={(id) => props.onOpen?.(id)}
    onCreated={() => {}}
    onDropNote={() => {}}
    onSignOut={() => {}}
    onShowTree={() => {}}
    onClose={() => {}}
    onError={() => {}}
  />
)
const button = (host: HTMLElement, name: string) =>
  [...host.querySelectorAll('button')].find((el) => el.textContent?.includes(name))!

beforeEach(() => {
  vi.stubGlobal('CSS', { escape: (text: string) => text })
  Element.prototype.scrollIntoView = () => {}
  localStorage.clear()
  drawn.mockReset()
})
afterEach(() => vi.unstubAllGlobals())

it('leaves the tree alone while a note is being written', () => {
  const { rerender, unmount } = render(navigation(vault))
  drawn.mockClear()
  // Every keystroke gives the app a new view of the vault.
  rerender(navigation({ ...vault, status: 'Saving locally', pending: 1 }))
  expect(drawn).not.toHaveBeenCalled()
  rerender(navigation({ ...vault, entries: [note('A.md'), note('B.md')] }))
  expect(drawn).toHaveBeenCalledWith('B.md')
  unmount()
})

it('uses the latest callbacks and files from a tree that was not drawn again', async () => {
  const before = vi.fn(),
    after = vi.fn()
  const { host, rerender, unmount } = render(navigation(vault, { onOpen: before }))
  rerender(navigation(vault, { onOpen: after }))
  act(() => host.querySelector<HTMLElement>('[data-entry="A.md"]')!.click())
  expect(before).not.toHaveBeenCalled()
  expect(after).toHaveBeenCalledWith('A.md')
  rerender(navigation({ ...vault, entries: [note('A.md'), note('Untitled.md')] }))
  await act(async () => button(host, 'New note').click())
  expect(calls.create).toHaveBeenCalledWith('Untitled (2).md', 'note', '')
  unmount()
})
