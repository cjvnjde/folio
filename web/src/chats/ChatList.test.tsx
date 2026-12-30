// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { getChats, renameChat, type ChatInfo, type Entry } from '../api'
import { render, type } from '../ui/testing'
import { iconPath } from '../vault/paths'
import { ChatList } from './ChatList'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getChats: vi.fn(),
  renameChat: vi.fn(async () => {}),
}))

const now = new Date(2026, 5, 20, 12)
const films: ChatInfo = { id: 'films', title: 'Slow films', at: now.toISOString() }
const trains: ChatInfo = {
  id: 'trains',
  title: 'Trains',
  at: new Date(2026, 5, 16, 9).toISOString(),
  documentId: 'rome',
}
const note: Entry = { id: 'rome', path: 'Trips/Rome.md', kind: 'note', revision: 1, size: 1, hash: '' }
const notes = new Map([[note.id, note]])

beforeEach(() => {
  vi.useFakeTimers({ now })
  vi.stubGlobal('CSS', { escape: (text: string) => text })
  Element.prototype.scrollIntoView = () => {}
  vi.mocked(getChats)
    .mockReset()
    .mockResolvedValue({ chats: [films, trains] })
  return () => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

async function list(given: Partial<ComponentProps<typeof ChatList>> = {}) {
  let changed = () => {}
  const props = {
    kind: 'all' as const,
    shown: true,
    online: true,
    watch: (_: string, heard: () => void) => {
      changed = heard
      return () => {}
    },
    notes,
    paths: new Map<string, Entry>(),
    vault: { online: true, assetURL: async (id: string) => `blob:${id}` },
    active: '',
    news: [],
    open: vi.fn(),
    remove: vi.fn(),
    onError: vi.fn(),
    ...given,
  }
  const { host: page, rerender } = render(<ChatList {...props} />)
  await act(async () => {})
  const row = (id: string) => page.querySelector<HTMLElement>(`button[data-chat="${id}"]`)!
  const press = (target: HTMLElement, key: string, init?: KeyboardEventInit) =>
    act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
    })
  return {
    ...props,
    page,
    row,
    press,
    update: (next: Partial<typeof props>) => act(async () => rerender(<ChatList {...props} {...next} />)),
    changed: () => act(async () => changed()),
  }
}

it('lists chats by day, with the note of those that have one', async () => {
  const { page, row, open } = await list({ active: 'films', news: ['trains', 'films'] })
  expect([...page.querySelectorAll('h2')].map((day) => day.textContent)).toEqual(['Today', 'Last 7 days'])
  expect(row('films').ariaCurrent).toBe('page')
  expect(row('trains').textContent).toBe('TrainsRome')
  // The open chat has nothing new.
  expect([...page.querySelectorAll('[aria-label="New answer"]')].map((dot) => dot.parentElement)).toEqual([
    row('trains'),
  ])
  await act(async () => row('trains').click())
  expect(open).toHaveBeenCalledExactlyOnceWith(trains)
})

it('marks a chat that waits for an answer, except the open one', async () => {
  vi.mocked(getChats).mockResolvedValue({ chats: [films, trains].map((chat) => ({ ...chat, asks: true })) })
  const { page, row } = await list({ active: 'films', news: ['trains'] })
  const marks = [...page.querySelectorAll('[aria-label="Waits for your answer"]')]
  expect(marks.map((dot) => dot.parentElement)).toEqual([row('trains')])
  expect(page.querySelector('[aria-label="New answer"]')).toBeNull()
})

it('shows the icon of the note beside its chats', async () => {
  const named = { ...note, path: 'Trips/🏛️ Rome.md' }
  const { row, update } = await list({ notes: new Map([[note.id, named]]) })
  const glyph = (id: string) => row(id).querySelector('.fn-glyph')!
  expect(glyph('trains').textContent).toBe('🏛️')
  expect(row('trains').querySelector('small')!.textContent).toBe('Rome')
  expect(glyph('films').querySelector('svg')).not.toBeNull()
  // A picture is a file with the ID of the note.
  const picture: Entry = { ...note, id: 'picture', kind: 'asset', path: iconPath(note.id) }
  await update({ notes, paths: new Map([[picture.path, picture]]) })
  expect(glyph('trains').querySelector('img')!.src).toBe('blob:picture')
  await update({ notes, paths: new Map() })
  expect(glyph('trains').querySelector('svg')).not.toBeNull()
})

it('asks only while it is shown, and follows what other devices do', async () => {
  const { page, row, changed, update } = await list({ shown: false })
  expect(getChats).not.toHaveBeenCalled()
  await update({ shown: true })
  expect(row('films')).toBeTruthy()
  vi.mocked(getChats).mockResolvedValue({ chats: [{ ...films, title: 'Renamed elsewhere' }] })
  await changed()
  expect(page.textContent).toContain('Renamed elsewhere')
  // Without a connection it keeps what it has.
  await update({ online: false })
  expect(row('films')).toBeTruthy()
})

it('shows one kind at once, and asks for more of it', async () => {
  const { page, row, update } = await list()
  let answer = (_: Awaited<ReturnType<typeof getChats>>) => {}
  vi.mocked(getChats).mockReturnValue(new Promise((resolve) => (answer = resolve)))
  await update({ kind: 'own' })
  expect(row('films')).toBeTruthy()
  expect(row('trains')).toBeNull()
  await act(async () => answer({ chats: [films], more: true }))
  vi.mocked(getChats)
    .mockClear()
    .mockResolvedValueOnce({ chats: [films], more: true })
  vi.mocked(getChats).mockResolvedValue({ chats: [{ ...films, id: 'older', title: 'Older' }] })
  await act(async () => page.querySelector<HTMLElement>('.chat-more')!.click())
  expect(vi.mocked(getChats).mock.calls.map(([asked]) => asked)).toEqual([
    { kind: 'own', limit: 100, offset: 0 },
    { kind: 'own', limit: 100, offset: 100 },
  ])
  expect(row('older')).toBeTruthy()
  expect(page.querySelector('.chat-more')).toBeNull()
})

it('tells why there is nothing', async () => {
  vi.mocked(getChats).mockResolvedValue({ chats: [] })
  const { page, update } = await list()
  const said = () => page.querySelector('[role="status"]')?.textContent
  expect(said()).toBe('No chats yet')
  await update({ kind: 'note' })
  expect(said()).toBe('No chats in notes')
  await update({ kind: 'own', online: false })
  expect(said()).toBe('Chats need a connection')
})

it('works with the keyboard: moves, renames and asks to delete', async () => {
  const { page, row, press, remove, onError } = await list()
  act(() => row('films').focus())
  await press(row('films'), 'ArrowDown')
  expect(document.activeElement).toBe(row('trains'))
  await press(row('trains'), 'Delete')
  expect(remove).toHaveBeenCalledExactlyOnceWith(trains)

  await press(row('trains'), 'F2')
  const field = page.querySelector<HTMLInputElement>('.chat-name')!
  expect(document.activeElement).toBe(field)
  vi.mocked(renameChat).mockRejectedValueOnce(new Error('No connection'))
  type(field, 'By train')
  await press(field, 'Enter')
  expect(onError).toHaveBeenCalledExactlyOnceWith('No connection')
  expect(field.isConnected).toBe(true)
  vi.mocked(getChats).mockResolvedValue({ chats: [films, { ...trains, title: 'By train' }] })
  await press(field, 'Enter')
  expect(renameChat).toHaveBeenLastCalledWith('trains', 'By train')
  expect(row('trains').textContent).toBe('By trainRome')
  expect(document.activeElement).toBe(row('trains'))
})

it('takes a word of an input method into the name, and saves with the next Enter', async () => {
  const { page, row, press } = await list()
  await press(row('films'), 'F2')
  const field = page.querySelector<HTMLInputElement>('.chat-name')!
  type(field, '映画')
  vi.mocked(renameChat).mockClear()
  // How Safari sends the Enter that takes the word.
  await press(field, 'Enter', { keyCode: 229 })
  expect(renameChat).not.toHaveBeenCalled()
  await press(field, 'Enter')
  expect(renameChat).toHaveBeenCalledExactlyOnceWith('films', '映画')
})

it('has a menu for each chat', async () => {
  const { row, press, remove } = await list()
  act(() => row('films').focus())
  await press(row('films'), 'ContextMenu')
  await act(async () => vi.advanceTimersByTimeAsync(50))
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(items.map((item) => item.textContent.trim())).toEqual(['RenameF2', 'Delete'])
  await act(async () => items[1].click())
  expect(remove).toHaveBeenCalledExactlyOnceWith(films)
})

it('goes on to the next chat once one is deleted', async () => {
  const { row, press, changed } = await list()
  act(() => row('films').focus())
  await press(row('films'), 'Delete')
  vi.mocked(getChats).mockResolvedValue({ chats: [trains] })
  await changed()
  expect(document.activeElement).toBe(row('trains'))
})

it('keeps the menu of a chat that another device deletes', async () => {
  const { row, press, changed, remove } = await list()
  act(() => row('films').focus())
  await press(row('films'), 'ContextMenu')
  await act(async () => vi.advanceTimersByTimeAsync(50))
  vi.mocked(getChats).mockResolvedValue({ chats: [trains] })
  await changed()
  expect(row('films')).toBeNull()
  await act(async () => document.querySelector<HTMLElement>('[role="menuitem"].danger')!.click())
  expect(remove).toHaveBeenCalledExactlyOnceWith(films)
})

it('renames no chat before its first answer', async () => {
  vi.mocked(getChats).mockResolvedValue({ chats: [{ ...films, running: true, unanswered: true }] })
  const { page, row, press } = await list()
  act(() => row('films').focus())
  await press(row('films'), 'F2')
  expect(page.querySelector('.chat-name')).toBeNull()
  await press(row('films'), 'ContextMenu')
  await act(async () => vi.advanceTimersByTimeAsync(50))
  expect(document.querySelector('[role="menuitem"]')!.ariaDisabled).toBe('true')
})

it('shows folder chats with the folder icon and name, and filters by folder', async () => {
  const folder: Entry = {
    id: 'thesis',
    path: 'Studies/Thesis',
    kind: 'folder',
    revision: 1,
    size: 0,
    hash: '',
  }
  const project: Entry = {
    id: 'thesis-proj',
    path: 'Studies/Thesis/🎓 Project.md',
    kind: 'note',
    revision: 1,
    size: 1,
    hash: '',
  }
  const folderChat: ChatInfo = {
    id: 'fc',
    title: 'Literature gaps',
    at: now.toISOString(),
    documentId: folder.id,
    folder: true,
  }
  vi.mocked(getChats).mockResolvedValue({ chats: [films, trains, folderChat] })
  const { row, update } = await list({
    notes: new Map([
      [note.id, note],
      [folder.id, folder],
    ]),
    projects: new Map([[folder.path, project]]),
  })
  expect(row('fc').querySelector('.fn-glyph')!.textContent).toBe('🎓')
  expect(row('fc').querySelector('small')!.textContent).toBe('Thesis')
  vi.mocked(getChats).mockResolvedValue({ chats: [folderChat] })
  await update({ kind: 'folder' })
  expect(row('fc')).toBeTruthy()
  expect(row('films')).toBeNull()
  expect(row('trains')).toBeNull()
})
