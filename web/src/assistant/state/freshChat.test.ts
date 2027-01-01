// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getConversations, getRuns, type Conversation, type RunInfo } from '../../api'
import { clearState, keepState, readState } from '../../sync/appState'
import { workspace } from '../testing'
import { FRESH_CHAT_DELAY_MS, freshChatKey, isFreshChat } from './freshChat'

vi.mock('../../api', async (original) => ({
  ...(await original<typeof import('../../api')>()),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  getCommentActivity: vi.fn(async () => ({})),
  getRuns: vi.fn(async () => []),
}))

const chat = (id: string, messages: { id: string; text: string }[]): Conversation => ({
  id,
  messages: messages.map(({ id: mid, text }, i) => ({
    id: mid,
    author: i % 2 === 0 ? 'user' : 'assistant',
    text,
    at: '2027-01-01T10:00:00Z',
  })),
})

beforeEach(() => {
  clearState()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-01-01T10:00:00Z'))
  vi.mocked(getConversations).mockResolvedValue([])
  vi.mocked(getRuns).mockResolvedValue([])
})

afterEach(() => {
  vi.useRealTimers()
  clearState()
})

describe('fresh chat mode', () => {
  it('starts on a new chat when loading a note with fresh-chat enabled', async () => {
    const { doc, book } = workspace()
    keepState(freshChatKey(doc.id), true)
    expect(isFreshChat(doc.id)).toBe(true)
    vi.mocked(getConversations).mockResolvedValue([chat('c1', [{ id: 'm1', text: 'Hi' }])])

    await book.open(doc.id)
    expect(book.get(doc.id).conversations).toHaveLength(1)
    expect(book.get(doc.id).conversationId).toBeUndefined()
  })

  it('still opens the latest chat when fresh-chat is off', async () => {
    const { doc, book } = workspace()
    vi.mocked(getConversations).mockResolvedValue([chat('c1', [{ id: 'm1', text: 'Hi' }])])

    await book.open(doc.id)
    expect(book.get(doc.id).conversationId).toBe('c1')
  })

  it('keeps an explicitly selected chat when fresh-chat is on', async () => {
    const { doc, book } = workspace()
    keepState(freshChatKey(doc.id), true)
    vi.mocked(getConversations).mockResolvedValue([chat('c1', [{ id: 'm1', text: 'Hi' }])])

    book.selectChat(doc.id, 'c1')
    await book.open(doc.id)
    expect(book.get(doc.id).conversationId).toBe('c1')
  })

  it('still shows a running chat found on resume when fresh-chat is on', async () => {
    const { doc, book } = workspace()
    keepState(freshChatKey(doc.id), true)
    vi.mocked(getConversations).mockResolvedValue([chat('c1', [{ id: 'm1', text: 'Hi' }])])
    const running: RunInfo = {
      id: 'r1',
      documentId: doc.id,
      conversationId: 'c1',
      prompt: 'Working',
      at: '2027-01-01T10:00:00Z',
    }
    vi.mocked(getRuns).mockResolvedValue([running])

    await book.open(doc.id)
    expect(book.get(doc.id).conversationId).toBe('c1')
  })

  it('resets only after the last message is seen, closed, and past the 5-second grace delay', () => {
    const { doc, book } = workspace()
    keepState(freshChatKey(doc.id), true)
    book.set(doc.id, {
      conversationId: 'c1',
      conversations: [
        chat('c1', [
          { id: 'q1', text: 'Ask' },
          { id: 'a1', text: 'Answer' },
        ]),
      ],
    })

    book.chatSeen(doc.id)
    book.chatClosed(doc.id)

    // Reopening within 5 seconds keeps the same chat (accidental close).
    vi.advanceTimersByTime(FRESH_CHAT_DELAY_MS - 1)
    expect(book.chatOpened(doc.id)).toBe(false)
    expect(book.get(doc.id).conversationId).toBe('c1')

    // Closing again restarts the grace timer; after 5 seconds reopening starts a new chat.
    book.chatClosed(doc.id)
    vi.advanceTimersByTime(FRESH_CHAT_DELAY_MS)
    expect(book.chatOpened(doc.id)).toBe(true)
    expect(book.get(doc.id).conversationId).not.toBe('c1')
    expect(book.get(doc.id).conversationId).toBeTruthy()
  })

  it('does not reset when closed while thinking or before seeing an unread answer', () => {
    const { doc, book } = workspace()
    keepState(freshChatKey(doc.id), true)
    const user = { id: 'q2', author: 'user' as const, text: 'Next', at: '2027-01-01T10:00:00Z' }
    const pending = { user, conversationId: 'c1', ai: true, controller: new AbortController() }
    book.set(doc.id, {
      conversationId: 'c1',
      conversations: [
        chat('c1', [
          { id: 'q1', text: 'Ask' },
          { id: 'a1', text: 'Answer' },
        ]),
      ],
    })
    book.chatSeen(doc.id)

    // User sends another message and closes while AI is thinking.
    book.set(doc.id, { running: [pending] })
    book.chatClosed(doc.id)
    vi.advanceTimersByTime(FRESH_CHAT_DELAY_MS * 3)

    // Answer arrives while closed (unread).
    book.over(doc.id, pending, [
      chat('c1', [
        { id: 'q1', text: 'Ask' },
        { id: 'a1', text: 'Answer' },
        { id: 'q2', text: 'Next' },
        { id: 'a2', text: 'Done' },
      ]),
    ])
    expect(book.chatOpened(doc.id)).toBe(false)
    expect(book.get(doc.id).conversationId).toBe('c1')

    // Once opened, marked read and seen, closing for 5s now starts a new chat.
    book.read(doc.id)
    book.chatSeen(doc.id)
    book.chatClosed(doc.id)
    vi.advanceTimersByTime(FRESH_CHAT_DELAY_MS)
    expect(book.chatOpened(doc.id)).toBe(true)
    expect(book.get(doc.id).conversationId).not.toBe('c1')
  })

  it('does not reset if a new message arrived while the chat was closed', () => {
    const { doc, book } = workspace()
    keepState(freshChatKey(doc.id), true)
    book.set(doc.id, {
      conversationId: 'c1',
      conversations: [
        chat('c1', [
          { id: 'q1', text: 'Ask' },
          { id: 'a1', text: 'Answer' },
        ]),
      ],
    })
    book.chatSeen(doc.id)
    book.chatClosed(doc.id)
    vi.advanceTimersByTime(FRESH_CHAT_DELAY_MS * 2)

    // Another device added a message while closed.
    book.set(doc.id, {
      conversations: [
        chat('c1', [
          { id: 'q1', text: 'Ask' },
          { id: 'a1', text: 'Answer' },
          { id: 'q2', text: 'From phone' },
          { id: 'a2', text: 'Reply' },
        ]),
      ],
    })
    expect(book.chatOpened(doc.id)).toBe(false)
    expect(book.get(doc.id).conversationId).toBe('c1')
  })

  it('does not reset when the chat was closed with an unsent draft', () => {
    const { doc, book } = workspace()
    keepState(freshChatKey(doc.id), true)
    book.set(doc.id, {
      conversationId: 'c1',
      conversations: [
        chat('c1', [
          { id: 'q1', text: 'Ask' },
          { id: 'a1', text: 'Answer' },
        ]),
      ],
    })
    book.chatSeen(doc.id)
    book.prompt(doc.id, { text: 'Half-written follow-up' })
    book.chatClosed(doc.id)
    vi.advanceTimersByTime(FRESH_CHAT_DELAY_MS * 2)

    expect(book.chatOpened(doc.id)).toBe(false)
    expect(book.get(doc.id).conversationId).toBe('c1')
  })

  it('starts a new chat when returning to the note after the grace delay', async () => {
    const { doc, book } = workspace()
    keepState(freshChatKey(doc.id), true)
    const list = [
      chat('c1', [
        { id: 'q1', text: 'Ask' },
        { id: 'a1', text: 'Answer' },
      ]),
    ]
    vi.mocked(getConversations).mockResolvedValue(list)
    book.set(doc.id, { conversationId: 'c1', conversations: list })
    await book.open(doc.id)
    book.chatSeen(doc.id)
    book.chatClosed(doc.id)

    await book.open('other-note')
    vi.advanceTimersByTime(FRESH_CHAT_DELAY_MS)
    await book.open(doc.id)

    expect(book.get(doc.id).conversationId).not.toBe('c1')
    expect(readState(freshChatKey(doc.id))).toBe(true)
  })
})
