// @vitest-environment jsdom
import { act, createRef, useSyncExternalStore } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { renameChat } from '../api'
import { type } from '../ui/testing'
import { render } from '../ui/testingDom'
import { ChatHeader } from './ChatHeader'
import { workspace } from './testing'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  getCommentActivity: vi.fn(async () => ({})),
  renameChat: vi.fn(async () => {}),
}))
beforeEach(() => void vi.mocked(renameChat).mockClear())

/** Opens the menu of a note with the chats `a`, which is open, and `b`. */
async function open() {
  const { doc, options, book } = workspace()
  const chat = (id: string, text: string) => ({
    id,
    messages: [{ id: id + 'q', author: 'user' as const, text, at: '2026-12-26' }],
  })
  book.set(doc.id, { conversationId: 'a', conversations: [chat('a', 'Why?'), chat('b', 'How?')] })
  vi.spyOn(book, 'refresh').mockResolvedValue()
  const expand = vi.fn()
  function Header() {
    const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
    return (
      <ChatHeader
        {...{ book, page, doc, options, expand }}
        input={createRef()}
        docked
        onMenu={vi.fn()}
        close={vi.fn()}
      />
    )
  }
  const { host, button } = await render(<Header />)
  await act(async () => button('Chats of this note').click())
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-chat="${id}"]`)
  return {
    host,
    book,
    options,
    expand,
    current: () => book.get(doc.id).conversationId,
    row,
    tool: (id: string, name: string) => row(id)!.querySelector<HTMLElement>(`[aria-label="${name}"]`),
    field: () => document.querySelector<HTMLInputElement>('.chat-name')!,
    menu: () => document.querySelector('.ai-menu[data-open]'),
  }
}
const press = (target: HTMLElement, key: string) =>
  act(async () => void target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))

it('renames a chat of the note in its row, without opening it', async () => {
  const { host, row, tool, field, menu, current, expand } = await open()
  // The mouse or the keyboard was at another chat before.
  await act(async () => row('a')!.focus())
  await act(async () => tool('b', 'Rename')!.click())
  expect(document.activeElement).toBe(field())
  type(field(), 'Steps')
  await press(field(), 'Enter')
  expect(renameChat).toHaveBeenCalledWith('b', 'Steps')
  expect(row('b')!.textContent).toBe('Steps')
  expect(document.activeElement).toBe(row('b'))
  expect(menu()).toBeTruthy()
  // The name of the open one shows in the header too.
  await press(row('a')!, 'F2')
  type(field(), 'Reasons')
  await press(field(), 'Enter')
  expect(host.textContent).toContain('Reasons')
  expect(current()).toBe('a')
  expect(expand).not.toHaveBeenCalled()
})

it('keeps the name after Escape, and the menu open', async () => {
  const { row, tool, field, menu } = await open()
  await act(async () => tool('b', 'Rename')!.click())
  type(field(), 'Steps')
  await press(field(), 'Escape')
  expect(renameChat).not.toHaveBeenCalled()
  expect(row('b')!.textContent).toBe('How?')
  expect(menu()).toBeTruthy()
})

it.each(['icon', 'key'])(
  'asks to delete a chat of the note with its %s, and closes the menu',
  async (way) => {
    const { row, tool, menu, options, current } = await open()
    if (way === 'key') await press(row('b')!, 'Backspace')
    else await act(async () => tool('b', 'Delete')!.click())
    const chat = { id: 'b', title: 'How?', at: '2026-12-26', documentId: 'page' }
    expect(options.removeChat).toHaveBeenCalledExactlyOnceWith(chat)
    expect(menu()).toBe(null)
    expect(current()).toBe('a')
  },
)

it('can’t rename a chat that the server doesn’t know yet', async () => {
  const { book, row, tool, field } = await open()
  const user = { id: 'cq', author: 'user' as const, text: 'When?', at: '2026-12-27' }
  const pending = { user, conversationId: 'c', ai: true, controller: new AbortController() }
  await act(async () => book.set('page', { pending }))
  expect(tool('c', 'Rename')).toBe(null)
  expect(tool('c', 'Delete')).toBeTruthy()
  await press(row('c')!, 'F2')
  expect(field()).toBe(null)
})

it('shows the icons of a chat that is held with a finger, and opens it with a tap', async () => {
  vi.useFakeTimers()
  try {
    const { row, current, expand } = await open()
    const touch = { bubbles: true, isPrimary: true, pointerType: 'touch' }
    const hold = (time: number) =>
      act(async () => {
        row('b')!.dispatchEvent(new PointerEvent('pointerdown', touch))
        vi.advanceTimersByTime(time)
        row('b')!.dispatchEvent(new PointerEvent('pointerup', touch))
        row('b')!.click()
      })
    await hold(600)
    expect(row('b')!.className).toBe('is-held')
    // No other one is highlighted beside it.
    expect(document.activeElement).toBe(row('b'))
    expect(current()).toBe('a')
    await hold(50)
    expect(current()).toBe('b')
    expect(expand).toHaveBeenCalledWith(true)
  } finally {
    vi.useRealTimers()
  }
})
