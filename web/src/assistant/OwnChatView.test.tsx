// @vitest-environment jsdom
import { act, createRef } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { getChat, getConversations, renameChat, type Conversation } from '../api'
import { type } from '../ui/testing'
import { render } from '../ui/testingDom'
import { OwnChatView } from './OwnChatView'
import { file, workspace } from './testing'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getChat: vi.fn(),
  getConversations: vi.fn(async () => []),
  getRuns: vi.fn(async () => []),
  renameChat: vi.fn(async () => {}),
}))
beforeEach(() => void vi.mocked(getChat).mockReset())

async function open({ fresh = false, online = true } = {}) {
  const { options, vault, book } = workspace()
  vault.online = online
  let answer!: (chat: Conversation) => void, fail!: (reason: Error) => void
  vi.mocked(getChat).mockReturnValue(new Promise((...settle) => ([answer, fail] = settle)))
  const [host, crumb, tools] = [0, 1, 2].map(() => document.body.appendChild(document.createElement('div')))
  const onTitle = vi.fn()
  const own = { id: 'c', fresh, host, crumb, tools, create: vi.fn(), change: vi.fn(), onTitle }
  await render(
    <OwnChatView {...{ book, own, input: createRef<HTMLElement>() }} options={{ ...options, own }} />,
  )
  return {
    bar: crumb,
    tools,
    options,
    onTitle,
    name: () => crumb.querySelector('.ai-title, .ai-menu-trigger')!.textContent,
    text: () => host.querySelector('.ai-log')!.textContent,
    answer: (messages: Conversation['messages']) =>
      act(async () => answer({ id: 'c', messages, title: messages.length ? 'Films' : '' })),
    fail: () => act(async () => fail(new Error('No answer'))),
  }
}
const messages = [
  { id: '1', author: 'user' as const, text: 'Slow films', at: '' },
  { id: '2', author: 'ai' as const, text: 'Paterson', at: '' },
]

it('calls no chat new that the server is still asked for', async () => {
  const { name, text, answer, onTitle } = await open()
  expect(name()).toBe('')
  expect(text()).toBe('')
  expect(onTitle).not.toHaveBeenCalled()
  await answer(messages)
  expect(name()).toBe('Films')
  expect(text()).toContain('Paterson')
  expect(onTitle.mock.calls).toEqual([['c', 'Films']])
})

it('shows a chat as new at once when it was made here, or once the server knows no message in it', async () => {
  const fresh = await open({ fresh: true })
  expect(fresh.name()).toBe('New chat')
  expect(fresh.text()).toContain('New chat')
  const other = await open()
  await other.answer([])
  expect(other.name()).toBe('New chat')
  expect(other.text()).toContain('New chat')
})

it('says why a chat can’t be shown', async () => {
  const offline = await open({ online: false })
  expect(offline.name()).toBe('')
  expect(offline.text()).toBe('Chats need a connection')
  const failed = await open()
  await failed.fail()
  expect(failed.name()).toBe('')
  expect(failed.text()).toBe('No answer')
})

it('is renamed and deleted in the menu behind its title', async () => {
  const { bar, options, name, answer } = await open()
  await answer(messages)
  const choose = async (label: string) => {
    await act(async () => bar.querySelector<HTMLElement>('[aria-label="Chat options"]')!.click())
    const items = [...document.querySelectorAll<HTMLElement>('.ai-menu[data-open] [role="menuitem"]')]
    await act(async () => items.find((item) => item.textContent.trim() === label)!.click())
  }
  await choose('Rename')
  const field = bar.querySelector<HTMLInputElement>('.chat-name')!
  type(field, 'Quiet films')
  await act(async () => field.blur())
  expect(renameChat).toHaveBeenCalledWith('c', 'Quiet films')
  expect(name()).toBe('Quiet films')
  await choose('Delete')
  expect(options.removeChat).toHaveBeenCalledWith({ id: 'c', title: 'Quiet films', at: '' })
})

it('shows folder context and project actions in the empty state of a folder chat', async () => {
  vi.mocked(getConversations).mockResolvedValue([])
  const folder = file('Studies/Thesis', { id: 'f-thesis', kind: 'folder' })
  const rootProject = file('Project.md', { id: 'p-root', kind: 'note' })
  const thesisProject = file('Studies/Thesis/🎓 Project.md', { id: 'p-thesis', kind: 'note' })
  const plain = file('Notes', { id: 'f-notes', kind: 'folder' })
  const { options, vault, book } = workspace()
  vault.entries = [folder, rootProject, thesisProject, plain]
  vault.doc = null as unknown as typeof vault.doc
  const openBeside = vi.fn()
  const [host, crumb, tools] = [0, 1, 2].map(() => document.body.appendChild(document.createElement('div')))
  const own = {
    id: 'fc1',
    documentId: folder.id,
    folder: true,
    fresh: true,
    host,
    crumb,
    tools,
    create: vi.fn(),
    change: vi.fn(),
    onTitle: vi.fn(),
  }
  const { update } = await render(
    <OwnChatView
      {...{ book, own, input: createRef<HTMLElement>() }}
      options={{ ...options, own, openBeside }}
    />,
  )
  expect(host.querySelector('.ai-chat-empty')!.textContent).toContain('Chat in Thesis')
  expect(host.querySelector('.ai-chat-empty')!.textContent).toContain(
    'Follows Project.md and 1 wider project. New notes go into Studies/Thesis/.',
  )
  expect(host.textContent).toContain('Chat in Thesis')
  await act(async () => host.querySelector<HTMLElement>('.ai-inline-link')!.click())
  expect(openBeside).toHaveBeenCalledWith('p-thesis')

  // Plain folder without its own Project.md offers creating one and opens it beside the chat.
  const created = file('Notes/Project.md', { id: 'p-notes', kind: 'note' })
  vault.create = vi.fn(async () => created) as unknown as typeof vault.create
  const plainOwn = { ...own, id: 'fc2', documentId: plain.id }
  await update(
    <OwnChatView
      {...{ book, own: plainOwn, input: createRef<HTMLElement>() }}
      options={{ ...options, own: plainOwn, openBeside }}
    />,
  )
  expect(host.querySelector('.ai-chat-empty')!.textContent).toContain('Chat in Notes')
  expect(host.querySelector('.ai-chat-empty')!.textContent).toContain(
    'Make a project for folder instructions.',
  )
  await act(async () => host.querySelector<HTMLElement>('.ai-inline-link')!.click())
  expect(vault.create).toHaveBeenCalledWith('Notes/Project.md', 'note', '')
  expect(openBeside).toHaveBeenCalledWith('p-notes')
})
