// @vitest-environment jsdom
import { act, createRef } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { getChat, type Conversation } from '../api'
import { render } from '../ui/testingDom'
import { OwnChatView } from './OwnChatView'
import { workspace } from './testing'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getChat: vi.fn(),
  getRuns: vi.fn(async () => []),
}))
beforeEach(() => void vi.mocked(getChat).mockReset())

async function open({ fresh = false, online = true } = {}) {
  const { options, vault, book } = workspace()
  vault.online = online
  let answer!: (chat: Conversation) => void, fail!: (reason: Error) => void
  vi.mocked(getChat).mockReturnValue(new Promise((...settle) => ([answer, fail] = settle)))
  const [host, bar] = [0, 1].map(() => document.body.appendChild(document.createElement('div')))
  const onTitle = vi.fn()
  const own = { id: 'c', fresh, host, bar, create: vi.fn(), onTitle }
  await render(
    <OwnChatView {...{ book, own, input: createRef<HTMLElement>() }} options={{ ...options, own }} />,
  )
  return {
    onTitle,
    name: () => bar.querySelector('.ai-title, .ai-menu-trigger')!.textContent,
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
