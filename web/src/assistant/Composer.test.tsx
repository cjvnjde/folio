// @vitest-environment jsdom
import { act, createRef, useState, useSyncExternalStore, type ComponentProps } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { render } from '../ui/testingDom'
import { Composer } from './Composer'
import { file, note, workspace } from './testing'
import { paste, press as key, typeInto } from './field/testingField'
import type { AssistantProps } from './state/types'

async function chat() {
  const { doc, options, book } = workspace()
  const answer = '```html-embed\n<button>1</button>\n```\n'
  const messages = [
    { id: 'q', author: 'user' as const, text: 'Make a button', at: '' },
    { id: 'a', author: 'ai' as const, text: answer, at: '' },
  ]
  book.set(doc.id, { conversationId: 'c', conversations: [{ id: 'c', messages }] })
  const input = createRef<HTMLElement>()
  const { host } = await render(
    <Composer
      {...{ book, doc, options, input }}
      page={book.get(doc.id)}
      insertPart={createRef()}
      expanded
      expand={vi.fn()}
      minimize={vi.fn()}
      close={vi.fn()}
    />,
  )
  await act(async () => input.current!.focus())
  return host
}
/** The open chat, which follows its book. */
function Shown(props: Pick<ComponentProps<typeof Composer>, 'book' | 'doc' | 'options' | 'input'>) {
  const { book, doc } = props
  const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
  return (
    <Composer
      {...props}
      page={page}
      insertPart={createRef()}
      expanded
      expand={vi.fn()}
      minimize={vi.fn()}
      close={vi.fn()}
    />
  )
}
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)))

it('stays open while an embedded page in an answer is used', async () => {
  const host = await chat()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const frame = host.querySelector('iframe')!
  await act(async () => {
    frame.focus()
    window.dispatchEvent(new Event('blur'))
  })
  await settle()
  expect(host.querySelector('iframe')).toBe(frame)
})

it('stays open behind a dialog, such as a picture that is shown large', async () => {
  const host = await chat()
  const large = document.body.appendChild(document.createElement('dialog'))
  onTestFinished(() => large.remove())
  large.open = true
  large.tabIndex = -1
  await act(async () => {
    large.focus()
    large.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  })
  await settle()
  expect(host.querySelector('iframe')).not.toBeNull()
})

it('stays open while another window is used', async () => {
  const host = await chat()
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  await act(async () => window.dispatchEvent(new Event('blur')))
  await settle()
  expect(host.querySelector('iframe')).not.toBeNull()
  focus.mockReturnValue(true)
  await act(async () => window.dispatchEvent(new Event('focus')))
  await settle()
  expect(host.querySelector('iframe')).not.toBeNull()
})

it('closes when an embedded page in the note is clicked', async () => {
  const host = await chat()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const frame = host.appendChild(document.createElement('iframe'))
  await act(async () => {
    frame.focus()
    window.dispatchEvent(new Event('blur'))
  })
  await settle()
  expect(host.querySelector('.ai-log')).toBeNull()
})

const message = (author: 'user' | 'ai', text: string) => ({ id: author, author, text, at: '' })
const messages = [message('user', 'Why?'), message('ai', 'Because.')]

/** A folded chat, whose answer nobody has seen yet. */
async function waiting(changes: Partial<AssistantProps> = {}) {
  const { doc, options, book } = workspace()
  book.set(doc.id, {
    conversationId: 'c',
    conversations: [{ id: 'c', messages }],
    unread: [{ chat: 'c', question: 'r-user' }],
  })
  const input = createRef<HTMLElement>()
  function Chat(changes: Partial<AssistantProps>) {
    const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
    const [expanded, expand] = useState(false)
    return (
      <Composer
        {...{ book, page, doc, input, expanded, expand }}
        options={{ ...options, ...changes }}
        insertPart={createRef()}
        minimize={vi.fn()}
        close={vi.fn()}
      />
    )
  }
  const { host, update } = await render(<Chat {...changes} />)
  const dot = () => host.querySelector('[aria-label="New answer"]')
  return {
    doc,
    host,
    input,
    dot,
    unread: () => book.get(doc.id).unread,
    set: book.set.bind(book, doc.id),
    update: (changes: Partial<AssistantProps>) => update(<Chat {...changes} />),
  }
}

it('shows that an answer waits, and opens it with a click on the title', async () => {
  const { host, input, dot, unread } = await waiting()
  expect(host.textContent).not.toContain('Because.')
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  await act(async () => void dot()!.dispatchEvent(press))
  expect(host.textContent).toContain('Because.')
  expect(document.activeElement).toBe(input.current)
  expect(unread()).toEqual([])
  expect(dot()).toBeNull()
})

it('opens an answer that waits as soon as the chat has the focus', async () => {
  const { host, input, unread } = await waiting()
  await act(async () => input.current!.focus())
  expect(host.textContent).toContain('Because.')
  expect(unread()).toEqual([])
})

it('shows with its messages that a chat goes on, once its field has the focus', async () => {
  const { host, input, set } = await waiting()
  await act(async () => set({ unread: [] }))
  expect(host.textContent).not.toContain('Because.')
  await act(async () => input.current!.focus())
  expect(host.textContent).toContain('Because.')
})

it('shows only the field for a new chat', async () => {
  const { host, input, set } = await waiting()
  await act(async () => set({ conversationId: 'new', unread: [] }))
  await act(async () => input.current!.focus())
  expect(host.querySelector('.ai-composer')!.classList).toContain('is-focused')
  expect(host.querySelector('.ai-log')).toBeNull()
})

it('shows the messages of a chat that comes after the focus', async () => {
  const { host, input, set } = await waiting()
  await act(async () => set({ conversationId: undefined, conversations: [], unread: [], asking: true }))
  await act(async () => input.current!.focus())
  expect(host.querySelector('.ai-log')).toBeNull()
  await act(async () => set({ conversationId: 'c', conversations: [{ id: 'c', messages }], asking: false }))
  expect(host.textContent).toContain('Because.')
})

it('leaves the field alone on a touchscreen where the conversation would take the keyboard away', async () => {
  const touch = vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  } as unknown as MediaQueryList)
  onTestFinished(() => touch.mockRestore())
  const { host, input, set } = await waiting({ chatBeside: true })
  await act(async () => set({ unread: [] }))
  await act(async () => input.current!.focus())
  expect(host.querySelector('.ai-log')).toBeNull()
})

it('has the height that the owner gave it, and can be dragged only while it has messages', async () => {
  const { host, input, set } = await waiting({ chatHeight: 200 })
  await act(async () => input.current!.focus())
  const composer = host.querySelector<HTMLElement>('.ai-composer')!
  expect(composer.style.getPropertyValue('--chat-height')).toBe('200px')
  expect(composer.classList.contains('is-sized')).toBe(true)
  const handle = () => host.querySelector('[role=separator]')
  expect(handle()!.getAttribute('aria-label')).toBe('Resize chat')
  await act(async () => set({ conversationId: 'new' }))
  expect(handle()).toBeNull()
  expect(composer.classList.contains('is-sized')).toBe(false)

  // A failed first message in a new chat keeps the warning compact instead of stretching to chatHeight.
  await act(async () =>
    set({
      conversationId: 'new',
      failed: [{ id: 'r1', conversationId: 'new', prompt: 'Hi', at: '', error: 'HTTP 400' }],
    }),
  )
  expect(host.querySelector('.ai-log.is-notice .ai-warning')?.textContent).toContain('HTTP 400')
  expect(composer.classList.contains('is-sized')).toBe(false)
  expect(composer.style.getPropertyValue('--chat-height')).toBe('')
  expect(handle()).toBeNull()
})

it('can have the whole page, also before its first message', async () => {
  const maximizeChat = vi.fn()
  const { doc, input, host, set } = await waiting({ maximizeChat })
  const button = () => host.querySelector<HTMLElement>('[aria-label="Give the chat the whole page"]')
  // Available right away so the header stays identical before and after the first message.
  expect(button()).not.toBeNull()
  await act(async () => input.current!.focus())
  await act(async () => button()!.click())
  expect(maximizeChat).toHaveBeenLastCalledWith({ id: 'c', documentId: doc.id })
  await act(async () => set({ conversationId: undefined }))
  await act(async () => button()!.click())
  expect(maximizeChat).toHaveBeenLastCalledWith({ id: expect.any(String), documentId: doc.id })
})

it('lets work that failed go on, also while the assistant answers a comment', async () => {
  const { host, input, set } = await waiting()
  const run = { id: 'r', conversationId: 'c', prompt: 'Why?', at: '', error: 'The provider is busy.' }
  const user = message('user', 'Shorter')
  const pending = { user, ai: true, controller: new AbortController(), threadId: 't' }
  await act(async () => input.current!.focus())
  await act(async () => set({ failed: [run], running: [pending] }))
  const goOn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Continue')!
  expect(goOn.disabled).toBe(false)
})

/** Two versions of a question, of which the newer one is on its way or failed. */
const edited = {
  user: { id: 'r-user', author: 'user' as const, text: 'Why, in short?', at: '2026-12-26T10:00:00Z' },
  conversationId: 'c',
  ai: true,
  after: '',
  was: 'user',
}

it('shows the arrows between versions while the answer is on its way, and can go back', async () => {
  const { host, input, set } = await waiting()
  await act(async () => input.current!.focus())
  const controller = new AbortController()
  await act(async () => set({ running: [{ ...edited, controller }] }))
  const texts = () =>
    [...host.querySelectorAll('.ai-message .ai-markdown')].map((text) => text.textContent.trim())
  const arrows = () => [...host.querySelectorAll('.ai-versions')].map((one) => one.textContent)
  const press = (label: string) =>
    act(async () => host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click())
  expect(texts()[0]).toBe('Why, in short?')
  expect(arrows()).toEqual(['2 of 2'])
  expect(host.querySelector('[aria-label="Edit message"]')).not.toBeNull()
  await press('Previous version')
  expect(texts()).toEqual(['Why?', 'Because.'])
  expect(arrows()).toEqual(['1 of 2'])
  expect(host.querySelector('.ai-thinking')).toBeNull()
  expect(controller.signal.aborted).toBe(false)
  await press('Next version')
  expect(texts()[0]).toBe('Why, in short?')
})

it('says only in the version that failed what went wrong', async () => {
  const { host, input, set } = await waiting()
  const { text: prompt, at } = edited.user
  const run = { id: 'r', conversationId: 'c', prompt, at, after: '', error: 'The provider is busy.' }
  await act(async () => input.current!.focus())
  await act(async () => set({ failed: [run] }))
  expect(host.textContent).toContain('The provider is busy.')
  await act(async () => set({ ends: { c: 'user' } }))
  expect(host.textContent).not.toContain('The provider is busy.')
})

it('stays open with the focus while a chat in the sidebar is pressed, and closes for the rest of it', async () => {
  const host = await chat()
  const field = document.activeElement
  const sidebar = document.body.appendChild(document.createElement('aside'))
  onTestFinished(() => sidebar.remove())
  sidebar.innerHTML = '<div class="chat-list"><button>A chat</button></div><button>A note</button>'
  const [another, elsewhere] = sidebar.querySelectorAll('button')
  // What a browser does with a press. It gives the focus away unless that is prevented.
  const press = (target: HTMLElement) =>
    act(async () => {
      target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      if (target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })))
        target.focus()
    })
  await press(another)
  expect(host.querySelector('.ai-log')).not.toBeNull()
  expect(document.activeElement).toBe(field)
  await press(elsewhere)
  expect(host.querySelector('.ai-log')).toBeNull()
  // Without an open chat, the list takes the focus as usual.
  await press(another)
  expect(document.activeElement).toBe(another)
})

it('closes when the focus moves to the note', async () => {
  const host = await chat()
  const editor = host.appendChild(document.createElement('textarea'))
  await act(async () => editor.focus())
  expect(host.querySelector('iframe')).toBeNull()
})

/** A chat with 200 pixels of room and 100 for each message. The second question has two versions. */
async function versions() {
  const { doc, options, book } = workspace()
  const turn = (name: string, after: string) => [
    { id: `q${name}`, author: 'user' as const, text: `Question ${name}`, at: '', after },
    { id: `a${name}`, author: 'ai' as const, text: `Answer ${name}`, at: '' },
  ]
  const messages = [
    ...turn('1', ''),
    ...turn('2', 'a1'),
    ...turn('3', 'a2'),
    ...turn('4', 'a3'),
    ...turn('new', 'a1'),
  ]
  book.set(doc.id, { conversationId: 'c', conversations: [{ id: 'c', messages }] })
  const again = vi.spyOn(book, 'again').mockResolvedValue(undefined)
  const input = createRef<HTMLElement>()
  const height = (el: Element) => el.querySelectorAll(':scope > .ai-message').length * 100
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(200)
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    return height(this)
  })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const log = this.closest('.ai-log')
    const at = log ? [...log.children].indexOf(this.closest('.ai-message')!) : 0
    return new DOMRect(0, at * 100 - (log?.scrollTop ?? 0), 100, 100)
  })
  onTestFinished(() => void vi.restoreAllMocks())
  const { host } = await render(<Shown {...{ book, doc, options, input }} />)
  await act(async () => input.current!.focus())
  const arrows = () => host.querySelector<HTMLElement>('.ai-versions')!
  const press = (name: string) =>
    act(async () => host.querySelector<HTMLElement>(`[aria-label="${name}"]`)!.click())
  return { host, input, arrows, press, again }
}

it('shows another version of a message in the same place, and keeps the focus on its arrows', async () => {
  const { host, arrows, press } = await versions()
  const top = () => arrows().getBoundingClientRect().top
  const before = top()
  await press('Previous version')
  expect(host.textContent).toContain('Answer 4')
  expect(top()).toBe(before)
  expect(document.activeElement).toBe(host.querySelector('[aria-label="Next version"]'))
  await press('Next version')
  expect(host.textContent).toContain('Answer new')
  expect(top()).toBe(before)
  expect(document.activeElement).toBe(host.querySelector('[aria-label="Previous version"]'))
})

it('changes a sent message in the field of the chat, with files and pictures', async () => {
  const doc = note('hello world')
  const { options, book } = workspace(doc, [doc, file('Plan.md')])
  const upload = vi.fn(async (picture: File) => file(picture.name, { kind: 'asset' }))
  Object.assign(options.vault, { upload })
  const passages = [{ id: 1, from: 0, to: 5, quote: 'hello' }]
  const messages = [
    { id: 'q', author: 'user' as const, text: 'Explain @quote:1', passages, at: '' },
    { id: 'a', author: 'ai' as const, text: 'It greets.', at: '' },
  ]
  book.set(doc.id, { conversationId: 'c', conversations: [{ id: 'c', messages }] })
  const again = vi.spyOn(book, 'again').mockResolvedValue()
  const input = createRef<HTMLElement>()
  const { host } = await render(<Shown {...{ book, doc, options, input }} />)
  await act(async () => input.current!.focus())
  const press = (name: string) =>
    act(async () => host.querySelector<HTMLElement>(`.ai-log [aria-label="${name}"]`)!.click())
  const field = () => host.querySelector<HTMLElement>('.ai-editing [contenteditable]')
  const send = () => host.querySelector<HTMLButtonElement>('.ai-editing [aria-label="Send"]')!

  await press('Edit message')
  expect(document.activeElement).toBe(field())
  expect(field()!.textContent).toBe('Explain @quote 1')
  // Nothing is different yet.
  expect(send().disabled).toBe(true)
  await typeInto(field()!, ' with @Pl')
  const [option] = document.querySelectorAll<HTMLElement>('.ai-menu-anchor [role="option"]')
  expect(option.textContent).toContain('Plan')
  await key('Enter')
  await paste([new File(['png'], 'image.png', { type: 'image/png' })])
  expect(send().disabled).toBe(false)
  await key('Enter')
  const [, was, written] = again.mock.lastCall!
  expect(was.id).toBe('q')
  expect(written.text.trim()).toBe('Explain @quote:1 with @Plan.md @image:1')
  expect(written.passages).toMatchObject([passages[0], { id: 1, image: true, file: 'image.png' }])

  // What was added goes away again, and the message in the field of the chat was never touched.
  await press('Cancel')
  expect(field()).toBeNull()
  expect(book.get(doc.id).drafts.prompt.text).toBe('')
  await press('Edit message')
  expect(field()!.textContent).toBe('Explain @quote 1')
  await key('Escape')
  expect(field()).toBeNull()
})

it('goes back to the prompt when a question is answered again', async () => {
  const { host, input, press, again } = await versions()
  const button = [...host.querySelectorAll<HTMLElement>('[aria-label="Try again"]')].at(-1)!
  await act(async () => button.focus())
  await press('Try again')
  expect(again).toHaveBeenCalled()
  expect(document.activeElement).toBe(input.current)
})

it('keeps a sent message as it is when its answer comes, with what is selected in it', async () => {
  const { host, input, set } = await waiting()
  const controller = new AbortController()
  const pending = { ai: true, conversationId: 'c', user: messages[0], controller }
  await act(async () => {
    set({ conversations: [], running: [pending] })
    input.current!.focus()
  })
  const sent = host.querySelector('.ai-user')!
  expect(sent.textContent).toContain('Why?')
  await act(async () => set({ conversations: [{ id: 'c', messages }], running: [] }))
  expect(host.textContent).toContain('Because.')
  expect(host.querySelector('.ai-user')).toBe(sent)
})

it('says above the folded field what the assistant does, and lists it beside the note', async () => {
  const { doc, options, book } = workspace()
  const user = { id: 'q-user', author: 'user' as const, text: 'Compare my trips', at: '' }
  const steps = [
    { step: 'Read the notes', status: 'in_progress' as const },
    { step: 'Compare them', status: 'pending' as const },
  ]
  const pending = {
    ai: true,
    user,
    conversationId: 'c',
    controller: new AbortController(),
    progress: 'Reading a note…',
    activity: [
      { kind: 'plan' as const, text: 'Plan', steps },
      { kind: 'search' as const, text: 'Searched for “trip”' },
    ],
  }
  const input = createRef<HTMLElement>()
  const expand = vi.fn()
  const element = () => (
    <Composer
      {...{ book, doc, options, input, expand }}
      page={book.get(doc.id)}
      insertPart={createRef()}
      expanded
      minimize={vi.fn()}
      close={vi.fn()}
    />
  )
  book.set(doc.id, { conversationId: 'c', running: [pending] })
  const { host, update } = await render(element())
  const line = () => host.querySelector<HTMLElement>('.ai-work-line')
  const list = () => host.querySelector('.ai-work-list')
  expect(line()!.textContent).toBe('Reading a note…')
  expect(host.querySelector('.ai-step')!.textContent).toBe('1 of 2')
  expect(list()).toBeNull()
  // The caret stays in the note, and the conversation folded.
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  await act(async () => {
    line()!.dispatchEvent(press)
    line()!.click()
  })
  expect(press.defaultPrevented).toBe(true)
  expect(host.querySelector('.ai-log')).toBeNull()
  const listed = [...list()!.querySelectorAll('li')].map((item) => item.textContent.trim())
  expect(listed).toEqual(['Searched for “trip”', 'Read the notes', 'Compare them'])
  await act(async () => void document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
  await settle()
  expect(list()).not.toBeNull()
  // The conversation says it itself.
  await act(async () => input.current!.focus())
  expect(line()).toBeNull()
  expect(host.querySelector('.ai-log .ai-working')!.textContent).toContain('Reading a note…')
  await act(async () => void document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
  expect(list()).not.toBeNull()
  // The answer ends it.
  book.set(doc.id, { running: [], unread: [{ chat: 'c', question: 'r-user' }] })
  await update(element())
  expect(line()).toBeNull()
  expect(list()).toBeNull()
  expect(host.querySelector('.ai-header .ai-unread')).not.toBeNull()
})

it('opens header menus over a folded chat without expanding the conversation', async () => {
  const { doc, options, book } = workspace()
  vi.spyOn(book, 'refresh').mockResolvedValue()
  const other = [message('user', 'Other?'), message('ai', 'Sure.')]
  book.set(doc.id, {
    conversationId: 'c',
    conversations: [
      { id: 'c', title: 'add word moniker', messages },
      { id: 'd', title: 'other chat', messages: other },
    ],
  })
  const input = createRef<HTMLElement>()
  function Floating() {
    const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
    const [expanded, expand] = useState(false)
    return (
      <Composer
        {...{ book, page, doc, options, input, expanded, expand }}
        insertPart={createRef()}
        minimize={vi.fn()}
        close={vi.fn()}
      />
    )
  }
  const { host, button } = await render(<Floating />)
  // Open the chat once, then fold it by clicking outside — expanded stays true while folded.
  await act(async () => input.current!.focus())
  expect(host.querySelector('.ai-log')).not.toBeNull()
  await act(async () => void document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
  expect(host.querySelector('.ai-log')).toBeNull()

  // Clicking the chat picker opens only the dropdown, not the conversation log.
  const trigger = button('Chats of this note')
  await act(async () => trigger.click())
  expect(document.querySelector('.ai-menu[data-open]')).not.toBeNull()
  expect(host.querySelector('.ai-log')).toBeNull()

  // Dismissing the dropdown keeps the conversation folded.
  await act(async () => trigger.click())
  await settle()
  expect(document.querySelector('.ai-menu[data-open]')).toBeNull()
  expect(host.querySelector('.ai-log')).toBeNull()

  // Opening the model popover while folded also keeps the conversation folded.
  await act(async () => button('Change model (server)').click())
  expect(document.querySelector('.ai-model-menu')).not.toBeNull()
  expect(host.querySelector('.ai-log')).toBeNull()
  await act(async () => {
    const next = [...document.querySelectorAll<HTMLButtonElement>('.ai-model-menu button')].find((b) =>
      b.textContent.includes('other'),
    )!
    next.click()
  })
  await settle()
  expect(host.querySelector('.ai-log')).toBeNull()

  // Selecting a chat from the dropdown opens that conversation.
  await act(async () => trigger.click())
  await act(async () => document.querySelector<HTMLElement>('[data-chat="d"]')!.click())
  await settle()
  expect(host.querySelector('.ai-log')).not.toBeNull()
  expect(host.textContent).toContain('Sure.')

  // Fold again, then pick "New chat" — switches to a new chat without expanding.
  await act(async () => void document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
  expect(host.querySelector('.ai-log')).toBeNull()
  await act(async () => trigger.click())
  await act(async () => {
    const fresh = [...document.querySelectorAll<HTMLElement>('.ai-menu [role="menuitem"]')].find((el) =>
      el.textContent.includes('New chat'),
    )!
    fresh.click()
  })
  await settle()
  expect(book.get(doc.id).conversationId).not.toBe('d')
  expect(trigger.textContent).toBe('New chat')
  expect(host.querySelector('.ai-log')).toBeNull()
})
