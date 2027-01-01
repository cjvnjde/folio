// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { act, createRef, useState } from 'react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { claimChanges, getChat, returnChanges, type Document, type Thread } from '../api'
import type { SourceRange } from '../markdown/passages'
import { render } from '../ui/testingDom'
import { microphone } from '../voice/testing'
import Assistant from './Assistant'
import { run, RunError } from './run/run'
import { note, workspace } from './testing'
import type { AssistantHandle, AssistantProps } from './state/types'

vi.mock('./run/run', async (original) => ({
  ...(await original<typeof import('./run/run')>()),
  run: vi.fn(),
}))
vi.mock('../voice/recorder', () => import('../voice/testing'))
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getChat: vi.fn(async (id: string) => ({ id, messages: [] })),
  getConversations: vi.fn(async () => []),
  getEdits: vi.fn(async () => ({})),
  getCommentActivity: vi.fn(async () => ({})),
  getRuns: vi.fn(async () => []),
  claimChanges: vi.fn(async () => ({ taken: true })),
  returnChanges: vi.fn(async () => ({ outcome: 'applied' })),
}))
beforeEach(() => {
  vi.useFakeTimers()
  return () => vi.useRealTimers()
})

const hello: SourceRange = { from: 0, to: 5, quote: 'hello' }
const world: SourceRange = { from: 6, to: 11, quote: 'world' }
const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms))

/** Writes a message into the chat and sends it. */
async function send(host: Element) {
  const field = EditorView.findFromDOM(host.querySelector<HTMLElement>('[aria-label="Message"]')!)!
  await act(async () => field.dispatch(field.state.replaceSelection('What is this?')))
  await act(async () => host.querySelector<HTMLElement>('button[aria-label="Send to AI"]')!.click())
}

async function assistant(ai: Partial<AssistantProps['session']['ai']> = {}) {
  const { doc, options, vault } = workspace()
  Object.assign(options.session.ai, ai)
  const comments = document.body.appendChild(document.createElement('div'))
  const handle = createRef<AssistantHandle>()
  const element = (changes: Partial<AssistantProps>) => (
    <Assistant {...options} commentsHost={comments} {...changes} ref={handle} />
  )
  const { host, update } = await render(element({}))
  return {
    host,
    comments,
    handle,
    /** Selects a passage, or shows the note with another text. */
    show: (selection: SourceRange | null, text = doc.text, changes: Partial<AssistantProps> = {}) =>
      update(
        element({ selection, rect: new DOMRect(), vault: { ...options.vault, doc: note(text) }, ...changes }),
      ),
    toolbar: () => host.querySelector('[aria-label="Passage actions"]'),
    /** Writes into the open comment. */
    type: (text: string) =>
      act(async () => {
        const field = EditorView.findFromDOM(comments.querySelector<HTMLElement>('[role="textbox"]')!)!
        field.dispatch(field.state.replaceSelection(text))
      }),
    vault,
    unsent: options.onUnsent,
    showChat: vi.mocked(options.showChat),
  }
}

it('offers actions for a passage once it stays selected', async () => {
  const { show, toolbar } = await assistant()
  await show(hello)
  await wait(100)
  await show(world)
  await wait(100)
  expect(toolbar()).toBeNull()
  await wait(100)
  expect(toolbar()).not.toBeNull()
  await show(null)
  expect(toolbar()).toBeNull()
})

it('keeps the actions while they change the style of the selected text', async () => {
  const { show, toolbar } = await assistant()
  await show(hello)
  await wait(200)
  await show({ from: 2, to: 7, quote: 'hello' }, '**hello** world')
  expect(toolbar()).not.toBeNull()
})

it('does not offer actions again for a passage when a picture beside it goes into the chat or gets a comment', async () => {
  const { show, toolbar, handle } = await assistant()
  await show(hello)
  await wait(200)
  await act(async () => handle.current!.compose(hello))
  expect(toolbar()).toBeNull()
  await act(async () => handle.current!.compose(world))
  expect(toolbar()).toBeNull()
  await act(async () => handle.current!.comment(world))
  expect(toolbar()).toBeNull()
})

it('drops an empty comment when something else is clicked, but not one with text', async () => {
  const { comments, handle, host, type } = await assistant()
  const cards = () => comments.querySelectorAll('.ai-card').length
  const clickNote = () =>
    act(async () => void host.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
  await act(async () => handle.current!.comment(hello))
  expect(cards()).toBe(1)
  await clickNote()
  expect(cards()).toBe(0)
  await act(async () => handle.current!.comment(hello))
  await type('Why?')
  await clickNote()
  expect(cards()).toBe(1)
})

it('keeps an empty comment while a panel is resized or a source in it is read', async () => {
  const { comments, handle } = await assistant()
  // The edge of its own panel or of the sidebar.
  const edge = document.body.appendChild(document.createElement('div'))
  edge.className = 'resize'
  onTestFinished(() => edge.remove())
  const source = document.body.appendChild(document.createElement('aside'))
  source.className = 'source-card'
  onTestFinished(() => source.remove())
  await act(async () => handle.current!.comment(hello))
  for (const target of [edge, source])
    await act(async () => void target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
  expect(comments.querySelectorAll('.ai-card')).toHaveLength(1)
})

it('drops an empty comment also when there was no microphone for it', async () => {
  const { comments, handle, host } = await assistant({ voiceModel: 'voice' })
  microphone.refusal = new Error('No microphone.')
  await act(async () => handle.current!.comment(hello))
  await act(async () => comments.querySelector<HTMLElement>('[aria-label="Dictate"]')!.click())
  expect(comments.textContent).toContain('No microphone.')
  await act(async () => void host.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
  expect(comments.querySelectorAll('.ai-card')).toHaveLength(0)
})

it('drops an empty comment also when another note opens without a click', async () => {
  const { show, handle, comments, type, vault } = await assistant()
  const elsewhere = { ...vault, doc: note('another one', { id: 'other' }) }
  const other = { vault: elsewhere as unknown as AssistantProps['vault'] }
  await show(hello)
  await act(async () => handle.current!.comment(hello))
  await type('Why?')
  await show(null, undefined, other)
  await show(world)
  expect(comments.textContent).toContain('Draft · Why?')
  await act(async () => handle.current!.comment(world))
  expect(comments.querySelectorAll('.ai-card')).toHaveLength(2)
  await show(null, undefined, other)
  await show(null)
  expect(comments.querySelectorAll('.ai-card')).toHaveLength(1)
})

it('shows no comments beside the text while AI is off', async () => {
  const { host, show } = await assistant({ voiceModel: 'voice' })
  const threads = [{ id: 't', ...hello, status: 'open', messages: [] }] as unknown as Thread[]
  const wide = new DOMRect(0, 0, 1200, 800)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(wide)
  onTestFinished(() => void vi.restoreAllMocks())
  const opened = { ...workspace().vault, doc: note('hello again', { id: 'other', threads }) }
  const vault = opened as unknown as AssistantProps['vault']
  await show(null, undefined, { vault, commentsHost: null })
  expect(host.querySelectorAll('.ai-card')).toHaveLength(1)
  expect(host.querySelector('[aria-label="Dictate"]')).not.toBeNull()
  await show(null, undefined, { vault, commentsHost: null, preferences: { enabled: false } })
  expect(host.querySelector('.ai-card')).toBeNull()
  expect(host.querySelector('[aria-label="Dictate"]')).toBeNull()
})

it('tells about an unsent comment once it is no longer beside the note', async () => {
  const { handle, host, show, type, unsent } = await assistant()
  await act(async () => handle.current!.comment(hello))
  expect(unsent).toHaveBeenLastCalledWith(0)
  await type('Why?')
  expect(unsent).toHaveBeenLastCalledWith(1)
  await show(null, undefined, { commentsHost: null })
  expect(unsent).toHaveBeenLastCalledWith(0)
  await act(async () => void host.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
  expect(unsent).toHaveBeenLastCalledWith(1)
})

it('changes the panel only once a touch is a tap, and another comment only with its click', async () => {
  const { comments, handle, host, type } = await assistant()
  const cards = () => [...comments.querySelectorAll('.ai-card')]
  const open = () => cards().map((card) => card.classList.contains('is-active'))
  const press = (target: Element, type: string, pointerType = 'mouse') =>
    act(async () => void target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType })))
  await act(async () => handle.current!.comment(hello))
  await press(host, 'pointerdown', 'touch')
  expect(open()).toEqual([true])
  await press(host, 'mousedown')
  expect(open()).toEqual([])

  await act(async () => handle.current!.comment(hello))
  await type('Why?')
  await act(async () => handle.current!.comment(world))
  expect(open()).toEqual([false, true])
  await press(cards()[0], 'pointerdown')
  await press(cards()[0], 'mousedown')
  expect(open()).toEqual([false, true])
  // The other one is empty, so it goes.
  await press(cards()[0], 'click')
  expect(open()).toEqual([true])
})

it('tells in the minimized chat that an answer waits, and opens it from there', async () => {
  const { host, show } = await assistant()
  let answer!: (result: Awaited<ReturnType<typeof run>>) => void
  vi.mocked(run).mockReturnValue(new Promise((resolve) => (answer = resolve)))
  const button = (name: string) => host.querySelector<HTMLElement>(`button[aria-label="${name}"]`)!
  const status = () => {
    const status = host.querySelector('.ai-bubble [role=status]')
    return status?.ariaLabel ?? status?.textContent
  }
  await send(host)
  await show(null, undefined, { minimized: true })
  expect(status()).toBe('Thinking')
  await act(async () => answer({ done: true, reply: 'A greeting.' }))
  expect(status()).toBe('New answer')
  await act(async () => button('Show chat').click())
  await show(null)
  expect(host.textContent).toContain('A greeting.')
  await show(null, undefined, { minimized: true })
  expect(status()).toBeUndefined()
})

const panel = () => {
  const host = document.body.appendChild(document.createElement('div'))
  onTestFinished(() => host.remove())
  return host
}
const field = (host: Element) => host.querySelector('[aria-label="Message"]')

it('opens a chat from a list over the note, ready to write', async () => {
  const { handle, host, showChat } = await assistant()
  await act(async () => handle.current!.showConversation('page', 'chat'))
  expect(host.querySelector('.ai-composer')!.classList).toContain('is-expanded')
  expect(document.activeElement).toBe(field(host))
  expect(showChat).not.toHaveBeenCalled()
})

it('shows a chat from a list at once, and lets it grow only out of its field', async () => {
  const { handle, host } = await assistant()
  const classes = () => host.querySelector('.ai-composer')!.classList
  await act(async () => handle.current!.showConversation('page', 'chat'))
  expect(classes()).toContain('is-still')
  await act(async () => void document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
  expect(classes()).not.toContain('is-expanded')
  // It folds in motion again.
  expect(classes()).not.toContain('is-still')
  await act(async () => (document.activeElement as HTMLElement).blur())
  await act(async () => host.querySelector<HTMLElement>('[aria-label="Message"]')!.focus())
  expect(classes()).toContain('is-expanded')
  expect(classes()).not.toContain('is-still')
})

it('shows a chat together with its note, but not later when the note did not open', async () => {
  const { handle, host, show, vault } = await assistant()
  const elsewhere = { ...vault, doc: note('another one', { id: 'other' }) }
  const other = { vault: elsewhere as unknown as AssistantProps['vault'] }
  const classes = () => host.querySelector('.ai-composer')!.classList
  let opened!: (value: boolean) => void
  const open = () =>
    act(async () => {
      const opening = new Promise<boolean>((resolve) => (opened = resolve))
      handle.current!.showConversation('other', 'chat', opening)
    })
  await open()
  expect(classes()).not.toContain('is-expanded')
  // The note is there a moment before the app knows that it opened.
  await show(null, undefined, other)
  expect(classes()).toContain('is-expanded')
  expect(classes()).toContain('is-still')
  expect(document.activeElement).toBe(field(host))
  await act(async () => opened(true))
  await show(null)
  expect(classes()).not.toContain('is-expanded')

  await open()
  await act(async () => opened(false))
  await show(null, undefined, other)
  expect(classes()).not.toContain('is-expanded')
})

it('opens it beside the note if the chat was there last, and leaves the focus alone later', async () => {
  const { handle, show, showChat } = await assistant()
  const chatHost = panel()
  await show(null, undefined, { chatBeside: true })
  await act(async () => handle.current!.showConversation('page', 'chat'))
  expect(showChat).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(document.body)
  // The panel comes after the note.
  await show(null, undefined, { chatBeside: true, chatHost })
  expect(field(chatHost)).not.toBeNull()
  expect(document.activeElement).toBe(field(chatHost))
  await act(async () => (document.activeElement as HTMLElement).blur())
  await show(null, 'hello there', { chatBeside: true, chatHost })
  expect(document.activeElement).toBe(document.body)
})

it('shows a message that was sent from the field in the place where the chat was last', async () => {
  const { host, show, showChat } = await assistant()
  vi.mocked(run).mockReturnValue(new Promise(() => {}))
  await show(null, undefined, { chatBeside: true })
  await send(host)
  expect(showChat).toHaveBeenCalledOnce()
  expect(host.querySelector('.ai-composer')!.classList).not.toContain('is-expanded')
})

it('moves the chat between its two places with one button, and keeps the focus in it', async () => {
  const { options } = workspace()
  const chatHost = panel()
  function Page() {
    const [beside, moveChat] = useState(false)
    return (
      <Assistant {...options} chatBeside={beside} chatHost={beside ? chatHost : null} moveChat={moveChat} />
    )
  }
  const { host } = await render(<Page />)
  const press = (name: string, place: Element) =>
    act(async () => place.querySelector<HTMLElement>(`button[aria-label="${name}"]`)!.click())
  await press('Open chat in right panel', host)
  expect(field(host)).toBeNull()
  expect(document.activeElement).toBe(field(chatHost))
  await press('Open chat over the note', chatHost)
  expect(field(chatHost)).toBeNull()
  expect(host.querySelector('.ai-composer')!.classList).toContain('is-expanded')
  expect(document.activeElement).toBe(field(host))
})

it('brings the chat over the note also while the panel of its place is closed', async () => {
  const { host, show, showChat } = await assistant()
  const moveChat = vi.fn()
  await show(null, undefined, { chatBeside: true, moveChat })
  const over = host.querySelector<HTMLElement>('button[aria-label="Open chat over the note"]')!
  expect(over.getAttribute('aria-pressed')).toBe('false')
  await act(async () => over.click())
  expect(moveChat).toHaveBeenCalledExactlyOnceWith(false)
  expect(showChat).not.toHaveBeenCalled()
})

describe('with a chat that stays beside the notes', () => {
  const chatOf = (documentId?: string) => ({
    ...{ id: 'c', documentId, fresh: true, create: vi.fn(), change: vi.fn(), onTitle: vi.fn() },
    close: vi.fn(),
  })
  /** Shows a chat in the panel beside the open note, or beside a file that is no note. */
  async function open(beside = chatOf(), doc: Document | null = note('hello world')) {
    const { options, vault } = workspace()
    options.maximizeChat = vi.fn()
    const chatHost = panel()
    const handle = createRef<AssistantHandle>()
    const element = (doc: Document | null, chat = beside) => {
      // The editor shows it too.
      if (doc) vault.doc = doc
      return (
        <Assistant
          {...options}
          {...{ beside: chat, chatHost }}
          vault={{ ...options.vault, doc }}
          file={doc ? undefined : 'paper'}
          chatBeside
          ref={handle}
        />
      )
    }
    const { host, update } = await render(element(doc))
    vi.mocked(run).mockReset().mockResolvedValue({ reply: 'Done.', done: true })
    const hint = () => chatHost.querySelector('.cm-placeholder')?.textContent
    const show = (doc: Document | null, chat = beside) => update(element(doc, chat))
    return { host, chatHost, beside, hint, show, options, handle }
  }
  const budget = note('Costs', { id: 'budget', path: 'Work/Budget.md' })

  it('is the same one while the owner goes from note to note, and asks about the open one', async () => {
    const { host, chatHost, hint, show } = await open()
    expect(field(host)).toBeNull()
    expect(hint()).toBe('Work with Page')
    const before = field(chatHost)
    await show(budget)
    expect(field(chatHost)).toBe(before)
    expect(hint()).toBe('Work with Budget')
    await send(chatHost)
    const [request] = vi.mocked(run).mock.lastCall!
    expect(request).toMatchObject({ conversationId: 'c', pageId: 'budget', text: 'Costs' })
    expect(request.documentId).toBeUndefined()
  })

  it('can be the one of another note, which its messages belong to', async () => {
    const { chatHost, show, hint } = await open(chatOf('page'))
    await show(budget)
    expect(hint()).toBe('Work with Budget')
    await send(chatHost)
    expect(vi.mocked(run).mock.lastCall![0]).toMatchObject({ documentId: 'page', pageId: 'budget' })
  })

  it('has the caret once another one is new there', async () => {
    const { chatHost, show } = await open({ ...chatOf(), fresh: false })
    expect(document.activeElement).toBe(document.body)
    await show(note('hello world'), { ...chatOf(), id: 'd' })
    expect(document.activeElement).toBe(field(chatHost))
  })

  it('takes a part of a file that is open beside it', async () => {
    const { chatHost, handle } = await open(chatOf(), null)
    await act(async () =>
      handle.current!.compose({ from: 0, to: 0, quote: 'the harbor', file: 'paper', page: 2 }),
    )
    expect(field(chatHost)!.textContent).toContain('@quote 1')
    expect(document.activeElement).toBe(field(chatHost))
  })

  it('is the same one on the whole page, also if its messages could not be loaded', async () => {
    vi.mocked(getChat).mockRejectedValueOnce(new Error('No connection'))
    const { chatHost, options } = await open({ ...chatOf(), fresh: false })
    await act(async () =>
      chatHost.querySelector<HTMLElement>('[aria-label="Give the chat the whole page"]')!.click(),
    )
    expect(options.maximizeChat).toHaveBeenCalledWith(expect.objectContaining({ id: 'c' }))
  })

  it('is there beside a file that is no note, and closes with its button', async () => {
    const { chatHost, beside, options } = await open(chatOf(), null)
    expect(field(chatHost)).not.toBeNull()
    await act(async () => chatHost.querySelector<HTMLElement>('[aria-label="Close chat"]')!.click())
    expect(options.hideChat).toHaveBeenCalledOnce()
    expect(beside.close).toHaveBeenCalledOnce()
  })
})

it('has one place for the conversation on a small screen', async () => {
  const { host, show, showChat } = await assistant()
  await show(null, undefined, { chatBeside: true, moveChat: undefined })
  await act(async () => host.querySelector<HTMLElement>('button[aria-label="Open chat"]')!.click())
  expect(showChat).toHaveBeenCalledOnce()
  expect(host.querySelector('[aria-label="Open chat in right panel"]')).toBeNull()
})

it('opens the panel for a question of the assistant, but not over what is open there', async () => {
  const { host, show, showChat } = await assistant()
  let ask!: () => void
  vi.mocked(run).mockImplementation((_prompt, _signal, watch) => {
    const question = { id: 'call', server: 'Mail', tool: 'send', arguments: '{}', answer: vi.fn() }
    ask = () => watch!.update!({ stream: '', progress: '', question })
    return new Promise(() => {})
  })
  const place = { chatBeside: true, chatCovered: true }
  await show(null, undefined, place)
  await send(host)
  showChat.mockClear()
  await act(async () => ask())
  expect(showChat).not.toHaveBeenCalled()
  await show(null, undefined, { ...place, chatCovered: false })
  expect(showChat).toHaveBeenCalledOnce()
})

it('gives the changes of an answer back when the page is closed before it made them', async () => {
  const { host, vault } = await assistant()
  const edits = [{ from: 0, to: 5, expected: 'hello', replacement: 'Hello' }]
  const actions = [{ kind: 'create_note' as const, path: 'New.md', text: '' }]
  vi.mocked(run).mockResolvedValue({ done: true, reply: 'Done.', edits, actions })
  vault.sync.mockReturnValue(new Promise(() => {}))
  await send(host)
  await vi.waitFor(() => expect(claimChanges).toHaveBeenCalled())
  await act(async () => window.dispatchEvent(new Event('pagehide')))
  const [id, { by }] = vi.mocked(claimChanges).mock.lastCall!
  expect(vi.mocked(returnChanges).mock.calls[0]).toEqual([id, by, undefined])
  expect(vault.create).not.toHaveBeenCalled()
})

it('clears stale chat errors on the open note when AI settings are updated', async () => {
  const { host, vault } = await assistant()
  const aiListeners = vault.watch.mock.calls.filter(([kind]) => kind === 'ai').map(([, fn]) => fn)
  expect(aiListeners.length).toBeGreaterThan(0)

  // First attempt fails with a provider error (like wrong API key -> HTTP 400).
  vi.mocked(run).mockRejectedValueOnce(
    new RunError('AI endpoint returned HTTP 400. Check the model and credentials.'),
  )
  await send(host)
  expect(host.querySelector('.ai-warning')?.textContent).toContain('HTTP 400')

  // Updating AI provider credentials notifies 'ai' and refreshes runs (where the 0-step failure was dropped).
  await act(async () => {
    for (const notify of aiListeners) notify()
  })
  expect(host.querySelector('.ai-warning')).toBeNull()
})
