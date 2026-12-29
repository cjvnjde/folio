// @vitest-environment jsdom
import { act, createRef, useState, useSyncExternalStore } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { render } from '../ui/testingDom'
import { Composer } from './Composer'
import { workspace } from './testing'
import type { AssistantProps } from './types'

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
      close={vi.fn()}
    />,
  )
  await act(async () => input.current!.focus())
  return host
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

it('stays open and large while another window is used', async () => {
  const host = await chat()
  const large = () => host.querySelector('.ai-composer')!.classList.contains('is-large')
  await act(async () => host.querySelector<HTMLElement>('[aria-label="Expand chat"]')!.click())
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  await act(async () => window.dispatchEvent(new Event('blur')))
  await settle()
  expect(host.querySelector('iframe')).not.toBeNull()
  expect(large()).toBe(true)
  focus.mockReturnValue(true)
  await act(async () => window.dispatchEvent(new Event('focus')))
  await settle()
  expect(large()).toBe(true)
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
  book.set(doc.id, { conversationId: 'c', conversations: [{ id: 'c', messages }], unread: ['c'] })
  const input = createRef<HTMLElement>()
  function Chat(changes: Partial<AssistantProps>) {
    const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
    const [expanded, expand] = useState(false)
    return (
      <Composer
        {...{ book, page, doc, input, expanded, expand }}
        options={{ ...options, ...changes }}
        insertPart={createRef()}
        close={vi.fn()}
      />
    )
  }
  const { host, update } = await render(<Chat {...changes} />)
  const dot = () => host.querySelector('[aria-label="New answer"]')
  return {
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

/** An open chat over the note, with the height that the owner gave it. */
async function sized(height?: number) {
  const keep = vi.fn()
  const { host, input, set, update } = await waiting({ chatHeight: height, setChatHeight: keep })
  await act(async () => set({ unread: [] }))
  await act(async () => input.current!.focus())
  const composer = host.querySelector<HTMLElement>('.ai-composer')!
  return {
    host,
    keep,
    set,
    update: (chatHeight?: number) => update({ chatHeight, setChatHeight: keep }),
    button: (name: string) => host.querySelector<HTMLElement>(`button[aria-label="${name}"]`),
    look: () => ({
      height: composer.style.getPropertyValue('--chat-height'),
      large: composer.classList.contains('is-large'),
    }),
  }
}

it('has the height that the owner gave it, and can be large for a while', async () => {
  const { button, look, keep } = await sized(200)
  expect(look()).toEqual({ height: '200px', large: false })
  await act(async () => button('Expand chat')!.click())
  expect(look()).toEqual({ height: '', large: true })
  await act(async () => button('Shrink chat')!.click())
  expect(look()).toEqual({ height: '200px', large: false })
  expect(keep).not.toHaveBeenCalled()
})

it('gets its usual height back with the button once it was dragged as far as that goes', async () => {
  const { button, look, keep, update } = await sized(window.innerHeight)
  expect(button('Expand chat')).toBeNull()
  await act(async () => button('Shrink chat')!.click())
  expect(keep.mock.calls).toEqual([[]])
  await update()
  expect(look()).toEqual({ height: '', large: false })
  expect(button('Expand chat')).not.toBeNull()
})

it('can be dragged only while it has messages', async () => {
  const { host, set } = await sized(200)
  const handle = () => host.querySelector('[role=separator]')
  expect(handle()!.getAttribute('aria-label')).toBe('Resize chat')
  await act(async () => set({ conversationId: 'new' }))
  expect(handle()).toBeNull()
})

it('lets work that failed go on only once the note is free', async () => {
  const { host, input, set } = await waiting()
  const run = { id: 'r', conversationId: 'c', prompt: 'Why?', at: '', error: 'The provider is busy.' }
  const user = message('user', 'Shorter')
  const pending = { user, ai: true, controller: new AbortController(), threadId: 't' }
  const goOn = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Continue')!
  await act(async () => input.current!.focus())
  await act(async () => set({ failed: [run], pending }))
  expect(goOn().disabled).toBe(true)
  expect(goOn().title).toBe('The assistant still works on this note')
  await act(async () => set({ pending: undefined }))
  expect(goOn().disabled).toBe(false)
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
  function Chat() {
    const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
    return (
      <Composer
        {...{ book, page, doc, options, input }}
        insertPart={createRef()}
        expanded
        expand={vi.fn()}
        close={vi.fn()}
      />
    )
  }
  const { host } = await render(<Chat />)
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
    set({ conversations: [], pending })
    input.current!.focus()
  })
  const sent = host.querySelector('.ai-user')!
  expect(sent.textContent).toContain('Why?')
  expect(host.querySelector('[aria-label="Edit message"]')).toBeNull()
  await act(async () => set({ conversations: [{ id: 'c', messages }], pending: undefined }))
  expect(host.textContent).toContain('Because.')
  expect(host.querySelector('.ai-user')).toBe(sent)
  expect(host.querySelector('[aria-label="Edit message"]')).not.toBeNull()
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
      close={vi.fn()}
    />
  )
  book.set(doc.id, { conversationId: 'c', pending })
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
  book.set(doc.id, { pending: undefined, unread: ['c'] })
  await update(element())
  expect(line()).toBeNull()
  expect(list()).toBeNull()
  expect(host.querySelector('.ai-header .ai-unread')).not.toBeNull()
})
