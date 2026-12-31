// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { compactChat, handoffChat, type Conversation } from '../../api'
import { count } from '../../lib/text'
import { type } from '../../ui/testing'
import { offer } from '../../ui/Toasts'
import { render } from '../../ui/testingDom'
import { ModelMenus } from './ModelMenus'
import { keyOf } from '../state/ownChat'
import { workspace } from '../testing'
import type { AssistantProps } from '../state/types'

vi.mock('../../api', async (original) => ({
  ...(await original<typeof import('../../api')>()),
  compactChat: vi.fn(),
  handoffChat: vi.fn(),
}))
vi.mock('../../ui/Toasts', () => ({ notify: vi.fn(), offer: vi.fn() }))
let typing = false
vi.mock('../../ui/typing', async (original) => ({
  ...(await original<typeof import('../../ui/typing')>()),
  useKeyboardOpen: () => typing,
}))

beforeEach(() => {
  typing = false
  vi.mocked(offer).mockReset()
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
  windows?: AssistantProps['session']['ai']['windows'],
) {
  const { doc, options, book } = workspace()
  if (windows) options.session.ai.windows = windows
  const key = extraOptions.own ? keyOf(chat.id) : doc.id
  book.set(key, { conversationId: chat.id, conversations: [chat] })
  // Like the assistant does with each change.
  book.props = { ...options, ...extraOptions }
  book.chat = key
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
    const mid = await mount(chatWith(62_400, 150_000), {}, { server: { size: 200_000, room: 150_000 } })
    const midBtn = mid.host.querySelector<HTMLButtonElement>('.ai-model-trigger')!
    const midRing = mid.host.querySelector<SVGSVGElement>('.ai-context-ring')!
    expect(midRing).toBeTruthy()
    expect(midRing.classList.contains('is-warm')).toBe(false)
    expect(midBtn.getAttribute('aria-label')).toContain(
      `${count(62_400)} / ${count(150_000)} tokens (42%) · ${count(200_000)} window · 84% cached`,
    )

    const high = await mount(chatWith(126_000, 150_000))
    const highRing = high.host.querySelector<SVGSVGElement>('.ai-context-ring')!
    expect(highRing.classList.contains('is-warm')).toBe(true)
  })

  it('recalculates limit and percentage when switching to a model with a different context window', async () => {
    const { host, book, key } = await mount(
      chatWith(90_000, 872_000),
      {},
      {
        server: { size: 1_000_000, room: 872_000 },
        other: { size: 128_000, room: 96_000 },
      },
    )

    // With the 1M default model: 90k / 872k = 10% -> inline ring hidden (< 15%).
    expect(host.querySelector('.ai-context-ring')).toBeNull()

    // Switch to the 128k model: 90k / 96k = 94% -> warm amber ring appears!
    await act(async () => book.prompt(key, { model: 'other' }))
    const btn = host.querySelector<HTMLButtonElement>('.ai-model-trigger')!
    const ring = host.querySelector<SVGSVGElement>('.ai-context-ring')!
    expect(ring).toBeTruthy()
    expect(ring.classList.contains('is-warm')).toBe(true)
    expect(btn.getAttribute('aria-label')).toContain(
      `${count(90_000)} / ${count(96_000)} tokens (94%) · ${count(128_000)} window`,
    )
  })

  it('compacts in place with an optional focus note and updates book state', async () => {
    vi.mocked(compactChat).mockResolvedValue({
      messageId: 't2-ai',
      summary: '## Goal\nKept citations.',
      contextUsed: 8_000,
      contextLimit: 150_000,
    })
    const { host, book, key } = await mount(
      chatWith(90_000, 150_000),
      {},
      { server: { size: 200_000, room: 150_000 } },
    )
    await act(async () => host.querySelector<HTMLButtonElement>('.ai-model-trigger')!.click())

    const popup = document.querySelector<HTMLElement>('.ai-model-menu')!
    expect(popup).toBeTruthy()
    expect(popup.textContent).toContain('60%')
    expect(popup.textContent).toContain(`${count(90_000)} / ${count(150_000)} tokens`)
    expect(popup.textContent).toContain(`Model window: ${count(200_000)} tokens`)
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

  describe('while a summary is on its way', () => {
    const popup = () => document.querySelector<HTMLElement>('.ai-model-menu[data-open]')
    const action = (name: string) =>
      [...popup()!.querySelectorAll('button')].find((button) => button.textContent?.includes(name))!
    const own = (id: string) => ({
      ...{ id, fresh: false, host: null, crumb: null, tools: null },
      ...{ create: vi.fn(), change: vi.fn(), onTitle: vi.fn() },
    })
    const fresh: Conversation = { id: 'chat-2', messages: [] }

    /** Starts one in the popover, which `end` lets succeed. */
    async function start(name: string, extraOptions: Partial<AssistantProps> = {}) {
      let end!: () => void
      vi.mocked(compactChat).mockReturnValue(
        new Promise((done) => (end = () => done({ messageId: 't2-ai', summary: 'All of it' }))),
      )
      if (name !== 'Compact now')
        vi.mocked(handoffChat).mockReturnValue(
          new Promise(
            (done) =>
              (end = () => done({ conversation: fresh, documentId: extraOptions.own ? undefined : 'page' })),
          ),
        )
      const mounted = await mount(chatWith(90_000, 150_000), extraOptions)
      const trigger = mounted.host.querySelector<HTMLElement>('.ai-model-trigger')!
      await act(async () => trigger.click())
      // The popover takes the focus a moment later.
      await until(() => !!popup()?.contains(document.activeElement))
      await act(async () => action(name).click())
      return { ...mounted, trigger, end: () => act(async () => end()) }
    }
    const note = () => document.body.appendChild(document.createElement('textarea'))
    /** Waits until something is so, in steps: React shows its changes at the end of each. */
    async function until(is: () => boolean) {
      for (let step = 0; step < 500 && !is(); step++)
        await act(() => new Promise<void>((done) => setTimeout(done, 5)))
      expect(is()).toBe(true)
    }
    /** It fades out first. Only then the focus goes back. */
    const gone = () => until(() => !document.querySelector('.ai-model-menu'))

    it('closes with Escape, says that it works, and can’t start twice', async () => {
      const { trigger, end, book, key, refocus } = await start('Compact now')
      await act(async () => {
        const target = document.activeElement!
        target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      expect(popup()).toBeNull()
      expect(trigger.ariaLabel).toContain('Compacting…')
      expect(trigger.querySelector('.spinner')).toBeTruthy()
      await gone()
      await act(async () => trigger.click())
      expect(action('Compacting…').disabled).toBe(true)
      expect(action('Start fresh with summary').disabled).toBe(true)
      refocus.mockClear()
      await end()
      expect(trigger.querySelector('.spinner')).toBeNull()
      expect(book.get(key).conversations[0].messages.at(-1)!.summary).toBe('All of it')
      // It was opened again after the start, so it stays.
      expect(popup()).toBeTruthy()
      expect(refocus).not.toHaveBeenCalled()
    })

    it('leaves the focus in the note at its end', async () => {
      const { end, refocus } = await start('Compact now')
      const text = note()
      await act(async () => text.focus())
      await end()
      await gone()
      expect(document.activeElement).toBe(text)
      expect(refocus).not.toHaveBeenCalled()
      text.remove()
    })

    it('gives the focus back to the field if it is still in the popover', async () => {
      const { end, refocus } = await start('Compact now')
      await end()
      await gone()
      expect(refocus).toHaveBeenCalledOnce()
    })

    it('leaves the owner where they went, and offers the new chat there', async () => {
      const chat = own('chat-1')
      const { update, end, book } = await start('Start fresh with summary', { own: chat })
      await update(null)
      const goToChat = vi.fn()
      book.props = { ...book.props, own: undefined, goToChat }
      book.chat = 'page'
      await end()
      expect(chat.change).not.toHaveBeenCalled()
      expect(offer).toHaveBeenCalledExactlyOnceWith('The new chat is ready.', 'Open', expect.any(Function))
      vi.mocked(offer).mock.lastCall![2]()
      expect(goToChat).toHaveBeenCalledWith({ id: 'chat-2', documentId: undefined, folder: undefined })
      expect(book.get(keyOf('chat-2')).conversations).toEqual([fresh])
    })

    it('doesn’t take the place of another chat of the note', async () => {
      const { end, book, key } = await start('Start fresh with summary')
      await act(async () => book.selectChat(key, 'chat-3'))
      await end()
      expect(book.get(key)).toMatchObject({ conversationId: 'chat-3' })
      expect(book.get(key).conversations.map(({ id }) => id)).toEqual(['chat-2', 'chat-1'])
      expect(offer).toHaveBeenCalledOnce()
    })
  })

  it('leaves the focus in the text while a touch keyboard is open, except for its own field', async () => {
    typing = true
    const { host } = await mount(chatWith(90_000, 150_000))
    const text = host.appendChild(document.createElement('textarea'))
    text.focus()
    const touch = { bubbles: true, cancelable: true, detail: 1, pointerType: 'touch', width: 20, height: 20 }
    /** Whether the browser would move the focus for this press. */
    const press = (target: Element) => target.dispatchEvent(new MouseEvent('mousedown', touch))
    const trigger = host.querySelector('.ai-model-trigger')!
    expect(press(trigger)).toBe(false)
    await act(async () => {
      for (const name of ['pointerdown', 'pointerup', 'click'])
        trigger.dispatchEvent(new PointerEvent(name, { ...touch, pressure: 1 }))
    })
    await act(() => new Promise<void>((done) => setTimeout(done, 60)))
    const popup = document.querySelector('.ai-model-menu[data-open]')!
    expect(document.activeElement).toBe(text)
    expect(press(popup.querySelector('.ai-pop-item')!)).toBe(false)
    expect(press(popup.querySelector('.ai-context-focus')!)).toBe(true)
  })

  // The server refuses it: a chat goes back only as far as its latest summary.
  it('disables Compact now while nothing came after the last summary', async () => {
    const { host } = await mount(chatWith(40_000, 150_000, { summary: '## Goal\nAlready summarized.' }))
    await act(async () => host.querySelector<HTMLButtonElement>('.ai-model-trigger')!.click())
    const popup = document.querySelector<HTMLElement>('.ai-model-menu')!
    const compactBtn = [...popup.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Compact now'),
    )!
    expect(compactBtn.disabled).toBe(true)
    expect(compactBtn.textContent).toContain('Already compacted')
  })
})
