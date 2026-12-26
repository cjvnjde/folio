// @vitest-environment jsdom
import { act, createRef, useSyncExternalStore } from 'react'
import { expect, it, vi } from 'vitest'
import { renameChat } from '../api'
import { type } from '../ui/testing'
import { render } from '../ui/testingDom'
import { ChatHeader } from './ChatHeader'
import { workspace } from './testing'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  renameChat: vi.fn(async () => {}),
}))

it('renames and deletes the chat of a note, like one without a note', async () => {
  const { doc, options, book } = workspace()
  const messages = [{ id: 'q', author: 'user' as const, text: 'Why?', at: '2026-12-26' }]
  book.set(doc.id, { conversationId: 'c', conversations: [{ id: 'c', messages }] })
  vi.spyOn(book, 'refresh').mockResolvedValue()
  function Header() {
    const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
    return (
      <ChatHeader
        {...{ book, page, doc, options }}
        input={createRef()}
        docked
        expand={vi.fn()}
        onMenu={vi.fn()}
        close={vi.fn()}
      />
    )
  }
  const { host, button } = await render(<Header />)
  const choose = async (name: string) => {
    await act(async () => button('Chats of this note').click())
    const items = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
    await act(async () => items.find((item) => item.textContent.trim() === name)!.click())
  }
  await choose('Rename')
  const name = host.querySelector<HTMLInputElement>('.chat-name')!
  type(name, 'Reasons')
  await act(async () => name.blur())
  expect(renameChat).toHaveBeenCalledWith('c', 'Reasons')
  expect(host.textContent).toContain('Reasons')
  await choose('Delete')
  expect(options.removeChat).toHaveBeenCalledWith({
    id: 'c',
    title: 'Reasons',
    at: '2026-12-26',
    documentId: 'page',
  })
})
