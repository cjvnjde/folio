// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { compactChat, handoffChat, type Conversation } from '../api'
import { type } from '../ui/testing'
import { render } from '../ui/testingDom'
import { ModelMenus } from './ModelMenus'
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

async function mount(
  chat: Conversation,
  extraOptions: Partial<AssistantProps> = {},
  windows?: Record<string, number>,
) {
  const { doc, options, book } = workspace()
  if (windows) options.session.ai.windows = windows
  const key = extraOptions.own ? keyOf(chat.id) : doc.id
  book.set(key, { conversationId: chat.id, conversations: [chat] })
  const onOpenChange = vi.fn()
  const refocus = vi.fn()
  function View() {
    const page = useSyncExternalStore(book.subscribe, () => book.get(key))
    return (
      <ModelMenus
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

describe('ContextIndicator inside ModelMenus', () => {
  it('hides the inline ring below 15% context usage', async () => {
    const { host } = await mount(chatWith(14_000, 150_000))
    expect(host.querySelector('.ai-model-trigger')).toBeTruthy()
    expect(host.querySelector('.ai-context-ring')).toBeNull()
  })

  it('says the concrete token numbers and shifts the ring to warm amber at 80%+', async () => {
    const mid = await mount(chatWith(62_400, 150_000), {}, { server: 200_000 })
    const midBtn = mid.host.querySelector<HTMLButtonElement>('.ai-model-trigger')!
    const midRing = mid.host.querySelector<SVGSVGElement>('.ai-context-ring')!
    expect(midRing).toBeTruthy()
    expect(midRing.classList.contains('is-warm')).toBe(false)
    expect(midBtn.getAttribute('aria-label')).toContain(
      '62,400 / 150,000 tokens (42%) · 200,000 window · 84% cached',
    )

    const high = await mount(chatWith(126_000, 150_000))
    const highRing = high.host.querySelector<SVGSVGElement>('.ai-context-ring')!
    expect(highRing.classList.contains('is-warm')).toBe(true)
  })

  describe('says all of it in a tooltip', () => {
    const tooltip = () => document.querySelector<HTMLElement>('.ai-context-tooltip[data-open]')
    beforeEach(() => {
      vi.useFakeTimers()
      return () => vi.useRealTimers()
    })
    async function button() {
      const { host } = await mount(chatWith(62_400, 150_000), {}, { server: 200_000 })
      const button = host.querySelector<HTMLButtonElement>('.ai-model-trigger')!
      const point = (type: string, pointerType: string, clientX = 5) =>
        act(async () => {
          button.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType, clientX }))
        })
      return { button, point, wait: () => act(async () => vi.advanceTimersByTime(500)) }
    }

    it('while the mouse rests on it', async () => {
      const { point, wait } = await button()
      await point('pointermove', 'mouse')
      expect(tooltip()).toBeNull()
      await wait()
      expect(tooltip()!.textContent).toContain('62,400 / 150,000 tokens (42%) · 200,000 window · 84% cached')
      await point('pointermove', 'mouse', 50)
      await act(async () => {})
      expect(tooltip()).toBeNull()
    })

    // The page would move under the finger, and the tap would miss the button.
    it('but not for a tap, which focuses the button too', async () => {
      const { button: tapped, point, wait } = await button()
      const matches = vi.spyOn(tapped, 'matches').mockReturnValue(false)
      await point('pointermove', 'touch')
      await point('pointerdown', 'touch')
      await act(async () => tapped.focus())
      await wait()
      expect(tooltip()).toBeNull()
      expect(matches).toHaveBeenCalledWith(':focus-visible')
    })

    it('when a key brings the focus to it', async () => {
      const { button: reached } = await button()
      vi.spyOn(reached, 'matches').mockReturnValue(true)
      await act(async () => reached.focus())
      expect(tooltip()).toBeTruthy()
      await act(async () => reached.blur())
      expect(tooltip()).toBeNull()
    })
  })

  it('recalculates limit and percentage when switching to a model with a different context window', async () => {
    const { host, book, key } = await mount(
      chatWith(90_000, 872_000),
      {},
      {
        server: 1_000_000,
        other: 128_000,
      },
    )

    // With the 1M default model: 90k / 872k = 10% -> inline ring hidden (< 15%).
    expect(host.querySelector('.ai-context-ring')).toBeNull()

    // Switch to the 128k model (room = 96,000): 90k / 96k = 94% -> warm amber ring appears!
    await act(async () => book.prompt(key, { model: 'other' }))
    const btn = host.querySelector<HTMLButtonElement>('.ai-model-trigger')!
    const ring = host.querySelector<SVGSVGElement>('.ai-context-ring')!
    expect(ring).toBeTruthy()
    expect(ring.classList.contains('is-warm')).toBe(true)
    expect(btn.getAttribute('aria-label')).toContain('90,000 / 96,000 tokens (94%) · 128,000 window')
  })

  it('compacts in place with an optional focus note and updates book state', async () => {
    vi.mocked(compactChat).mockResolvedValue({
      messageId: 't2-ai',
      summary: '## Goal\nKept citations.',
      contextUsed: 8_000,
      contextLimit: 150_000,
    })
    const { host, book, key } = await mount(chatWith(90_000, 150_000), {}, { server: 200_000 })
    await act(async () => host.querySelector<HTMLButtonElement>('.ai-model-trigger')!.click())

    const popup = document.querySelector<HTMLElement>('.ai-model-menu')!
    expect(popup).toBeTruthy()
    expect(popup.textContent).toContain('60%')
    expect(popup.textContent).toContain('90,000 / 150,000 tokens')
    expect(popup.textContent).toContain('Model window: 200,000 tokens')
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
    // Dropped to ~5% (< 15%), so the quiet inline ring hides itself automatically.
    expect(host.querySelector('.ai-context-ring')).toBeNull()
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
      crumb: null,
      tools: null,
      create: vi.fn(),
      change,
      onTitle: vi.fn(),
    }
    const { host, book } = await mount(chatWith(120_000, 150_000), { own })
    await act(async () => host.querySelector<HTMLButtonElement>('.ai-model-trigger')!.click())

    const popup = document.querySelector<HTMLElement>('.ai-model-menu')!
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
    await act(async () => host.querySelector<HTMLButtonElement>('.ai-model-trigger')!.click())
    const popup = document.querySelector<HTMLElement>('.ai-model-menu')!
    const compactBtn = [...popup.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Compact now'),
    )!
    expect(compactBtn.disabled).toBe(true)
    expect(compactBtn.textContent).toContain('Already compacted')
  })
})
