// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { compactChat, handoffChat, type Conversation } from '../api'
import { type } from '../ui/testing'
import { render } from '../ui/testingDom'
import { ContextIndicator } from './ContextIndicator'
import { keyOf } from './ownChat'
import { workspace } from './testing'
import type { AssistantProps } from './types'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  compactChat: vi.fn(),
  handoffChat: vi.fn(),
}))

beforeEach(() => {
  vi.mocked(compactChat).mockReset()
  vi.mocked(handoffChat).mockReset()
})

function chatWith(
  contextUsed: number,
  contextLimit: number,
  extra: Partial<Conversation['messages'][number]> = {},
): Conversation {
  return {
    id: 'chat-1',
    title: 'Research',
    messages: [
      { id: 't1-user', author: 'user', text: 'First question', at: '2026-12-30T10:00:00Z' },
      { id: 't1-ai', author: 'ai', text: 'First answer', at: '2026-12-30T10:00:05Z' },
      { id: 't2-user', author: 'user', text: 'Second question', at: '2026-12-30T10:01:00Z' },
      {
        id: 't2-ai',
        author: 'ai',
        text: 'Second answer',
        at: '2026-12-30T10:01:05Z',
        contextUsed,
        contextLimit,
        cost: [
          { role: 'default', model: 'claude-sonnet', calls: 2, read: 50000, cached: 42000, written: 1000 },
        ],
        ...extra,
      },
    ],
  }
}

async function mount(chat: Conversation, extraOptions: Partial<AssistantProps> = {}) {
  const { doc, options, book } = workspace()
  const key = extraOptions.own ? keyOf(chat.id) : doc.id
  book.set(key, { conversationId: chat.id, conversations: [chat] })
  const onOpenChange = vi.fn()
  const refocus = vi.fn()
  function View() {
    const page = useSyncExternalStore(book.subscribe, () => book.get(key))
    return (
      <ContextIndicator
        book={book}
        page={page}
        doc={{ ...doc, id: key }}
        options={{ ...options, ...extraOptions }}
        menu={{ side: 'bottom', refocus, onOpenChange }}
      />
    )
  }
  const rendered = await render(<View />)
  return { ...rendered, book, options, key, onOpenChange, refocus }
}

describe('ContextIndicator', () => {
  it('stays hidden below 15% context usage', async () => {
    const { host } = await mount(chatWith(14_000, 150_000))
    expect(host.querySelector('.ai-context-trigger')).toBeNull()
  })

  it('shows muted ring at moderate usage and shifts to warm amber at 80%+', async () => {
    const mid = await mount(chatWith(60_000, 150_000))
    const midBtn = mid.host.querySelector<HTMLButtonElement>('.ai-context-trigger')!
    expect(midBtn).toBeTruthy()
    expect(midBtn.classList.contains('is-warm')).toBe(false)
    expect(midBtn.title).toBe('60k / 150k tokens (40%) · 84% cached')

    const high = await mount(chatWith(126_000, 150_000))
    const highBtn = high.host.querySelector<HTMLButtonElement>('.ai-context-trigger')!
    expect(highBtn.classList.contains('is-warm')).toBe(true)
    expect(highBtn.title).toBe('126k / 150k tokens (84%) · 84% cached')
  })

  it('compacts in place with an optional focus note and updates book state', async () => {
    vi.mocked(compactChat).mockResolvedValue({
      messageId: 't2-ai',
      summary: '## Goal\nKept citations.',
      contextUsed: 8_000,
      contextLimit: 150_000,
    })
    const { host, book, key } = await mount(chatWith(90_000, 150_000))
    await act(async () => host.querySelector<HTMLButtonElement>('.ai-context-trigger')!.click())

    const popup = document.querySelector<HTMLElement>('.ai-context-menu')!
    expect(popup).toBeTruthy()
    expect(popup.textContent).toContain('60%')
    expect(popup.textContent).toContain('90k / 150k tokens')
    expect(popup.textContent).toContain('84% cached')

    const input = popup.querySelector<HTMLInputElement>('.ai-context-focus')!
    type(input, 'Keep citations table')
    const compactBtn = [...popup.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Compact now'),
    )!
    await act(async () => compactBtn.click())

    expect(compactChat).toHaveBeenCalledWith('chat-1', {
      focus: 'Keep citations table',
      after: 't2-ai',
      model: undefined,
      reasoningEffort: undefined,
    })
    const updated = book.get(key).conversations[0].messages.find((m) => m.id === 't2-ai')!
    expect(updated.summary).toBe('## Goal\nKept citations.')
    expect(updated.contextUsed).toBe(8_000)
    // Dropped to ~5% (< 15%), so the quiet ring hides itself automatically.
    expect(host.querySelector('.ai-context-trigger')).toBeNull()
  })

  it('starts a fresh handoff chat and switches to it without altering the original', async () => {
    const fresh: Conversation = {
      id: 'chat-2',
      title: 'Research (continued)',
      messages: [
        {
          id: 'n1-user',
          author: 'user',
          text: 'Continued from @[Research](/chat/chat-1)',
          at: '2026-12-30T10:05:00Z',
        },
        {
          id: 'n1-ai',
          author: 'ai',
          text: '## Goal\nClean brief.',
          at: '2026-12-30T10:05:00Z',
          contextUsed: 4000,
          contextLimit: 150_000,
        },
      ],
    }
    vi.mocked(handoffChat).mockResolvedValue({ conversation: fresh })
    const change = vi.fn()
    const own = {
      id: 'chat-1',
      fresh: false,
      host: null,
      bar: null,
      create: vi.fn(),
      change,
      onTitle: vi.fn(),
    }
    const { host, book } = await mount(chatWith(120_000, 150_000), { own })
    await act(async () => host.querySelector<HTMLButtonElement>('.ai-context-trigger')!.click())

    const popup = document.querySelector<HTMLElement>('.ai-context-menu')!
    const handoffBtn = [...popup.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Start fresh with summary'),
    )!
    await act(async () => handoffBtn.click())

    expect(handoffChat).toHaveBeenCalledWith('chat-1', {
      focus: undefined,
      after: 't2-ai',
      model: undefined,
      reasoningEffort: undefined,
    })
    expect(change).toHaveBeenCalledWith('chat-2')
    expect(book.get(keyOf('chat-2')).conversations[0].id).toBe('chat-2')
  })

  it('disables Compact now when the chat is already compacted on its single turn', async () => {
    const compactedChat: Conversation = {
      id: 'chat-1',
      title: 'Research',
      messages: [
        { id: 't1-user', author: 'user', text: 'Question', at: '2026-12-30T10:00:00Z' },
        {
          id: 't1-ai',
          author: 'ai',
          text: 'Answer',
          at: '2026-12-30T10:00:05Z',
          summary: '## Goal\nAlready summarized.',
          contextUsed: 40_000,
          contextLimit: 150_000,
        },
      ],
    }
    const { host } = await mount(compactedChat)
    await act(async () => host.querySelector<HTMLButtonElement>('.ai-context-trigger')!.click())
    const popup = document.querySelector<HTMLElement>('.ai-context-menu')!
    const compactBtn = [...popup.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Compact now'),
    )!
    expect(compactBtn.disabled).toBe(true)
    expect(compactBtn.textContent).toContain('Already compacted')
  })
})
