// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { getChats, renameChat, type ChatInfo } from '../api'
import type { Vault } from '../sync/types'
import { render, type } from '../ui/testing'
import { ChatsDialog } from './ChatsDialog'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getChats: vi.fn(),
  renameChat: vi.fn(async () => {}),
}))

// jsdom has no modal dialogs.
vi.mock('../ui/Modal', () => ({ Modal: ({ children }: { children: ReactNode }) => children }))

const at = new Date().toISOString()
const films: ChatInfo = { id: 'films', title: 'Slow films', at }
const trains: ChatInfo = {
  id: 'trains',
  title: 'Trains',
  at,
  documentId: 'rome',
  excerpt: 'By train to Rome',
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(getChats)
    .mockReset()
    .mockResolvedValue({ chats: [films, trains] })
  return () => vi.useRealTimers()
})

async function dialog() {
  let changed = () => {}
  const vault = {
    entries: [{ id: 'rome', path: 'Trips/Rome.md' }],
    watch: (_: string, heard: () => void) => {
      changed = heard
      return () => {}
    },
  } as unknown as Vault
  const open = vi.fn()
  const remove = vi.fn(async () => {})
  const wait = () => act(() => vi.advanceTimersByTimeAsync(200))
  const { host: page } = render(<ChatsDialog vault={vault} open={open} remove={remove} close={() => {}} />)
  await wait()
  const button = (name: string) =>
    [...page.querySelectorAll('button')].find((b) => (b.ariaLabel ?? b.textContent).startsWith(name))!
  const click = (name: string) =>
    act(async () => {
      button(name).click()
    })
  return { page, open, remove, wait, button, click, changed: () => act(async () => changed()) }
}

it('lists all chats, with the note of those that have one', async () => {
  const { open, button, click } = await dialog()
  expect(button('Slow films').textContent).toBe('Slow filmsToday')
  expect(button('Trains').textContent).toBe('TrainsRome · TodayBy train to Rome')
  await click('Trains')
  expect(open).toHaveBeenCalledExactlyOnceWith(trains)
})

it('searches once the typing rests, and shows more when there is more', async () => {
  const { page, wait, click } = await dialog()
  const field = page.querySelector('input')!
  vi.mocked(getChats).mockResolvedValue({ chats: [films], more: true })
  type(field, 'sl')
  type(field, 'slow')
  await wait()
  expect(vi.mocked(getChats).mock.calls.map(([asked]) => asked.search)).toEqual(['', 'slow'])
  expect(page.querySelector('mark')?.textContent).toBe('Slow')
  await click('Show more')
  await wait()
  expect(vi.mocked(getChats).mock.lastCall![0]).toEqual({ search: 'slow', limit: 120 })
  vi.mocked(getChats).mockResolvedValue({ chats: [] })
  type(field, 'nothing')
  await wait()
  expect(page.querySelector('[role="status"]')?.textContent).toBe('No matches')
})

it('renames a chat in its row, and deletes one only after a question', async () => {
  const { page, remove, click, wait, button } = await dialog()
  await click('Rename Slow films')
  const field = page.querySelector<HTMLInputElement>('.chat-name')!
  type(field, 'Films to see')
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(renameChat).toHaveBeenCalledExactlyOnceWith('films', 'Films to see')
  expect(page.querySelector('.chat-name')).toBeNull()

  await click('Delete Slow films')
  expect(remove).not.toHaveBeenCalled()
  await click('Cancel')
  await click('Delete Slow films')
  vi.mocked(getChats).mockResolvedValue({ chats: [trains] })
  await click('Delete')
  await wait()
  expect(remove).toHaveBeenCalledExactlyOnceWith(films)
  expect(button('Slow films')).toBeUndefined()
})

it('follows what other devices do with the chats', async () => {
  const { changed, button } = await dialog()
  vi.mocked(getChats).mockResolvedValue({ chats: [{ ...films, title: 'Renamed elsewhere' }] })
  await changed()
  expect(button('Renamed elsewhere')).toBeTruthy()
})
