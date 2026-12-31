// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { expect, it, vi } from 'vitest'
import type { Document, Thread } from '../../api'
import { type } from '../../ui/testing'
import { render } from '../../ui/testingDom'
import type { AssistantProps } from '../state/types'
import type { Book } from '../run/book'
import { workspace } from '../testing'
import { Threads } from './Threads'
import { microphone } from '../../voice/testing'

vi.mock('../../api', async (original) => ({
  ...(await original<object>()),
  transcribe: vi.fn(async () => 'two words'),
}))
vi.mock('../../voice/recorder', () => import('../../voice/testing'))
vi.mock('../../voice/sound', () => ({
  finished: async (blob: Blob) => ({ blob, ext: 'm4a', seconds: 3 }),
  async *pieces(blob: Blob) {
    yield { file: blob, until: Infinity, last: true, progress: 1 }
  },
}))

function Panel({
  book,
  doc,
  options,
  active,
  select,
  floating = false,
}: {
  book: Book
  doc: Document
  options: AssistantProps
  active: string | null
  select: (thread: Thread | null) => void
  floating?: boolean
}) {
  const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
  return (
    <Threads
      {...{ book, doc, options, active, select, page, floating }}
      comment={vi.fn()}
      reattach={vi.fn()}
      close={vi.fn()}
    />
  )
}

const field = (host: HTMLElement) => host.querySelector<HTMLElement>('[role="textbox"]')

it('shows and discards an unsent comment whose passage is gone', async () => {
  const { doc, options, book } = workspace()
  const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
  book.input(doc.id, id, 'Why this greeting?')
  const select = vi.fn()
  const { host, button } = await render(
    <Panel {...{ book, options, select }} doc={{ ...doc, text: 'bye world' }} active={id} />,
  )
  expect(host.querySelector('.ai-card')!.textContent).toContain('Why this greeting?')
  await act(async () => button('Discard').click())
  expect(book.get(doc.id).drafts).toMatchObject({ comments: [], inputs: {} })
  expect(host.querySelector('.ai-card')).toBeNull()
  expect(select).toHaveBeenCalledWith(null)
})

it('keeps an empty comment when another window is used, not when the comment is left', async () => {
  const { doc, options, book } = workspace()
  const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
  const select = vi.fn()
  const { host } = await render(<Panel {...{ book, doc, options, select }} active={id} />)
  const input = field(host)!
  const leave = () =>
    act(async () => {
      input.focus()
      input.blur()
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  await leave()
  expect(select).not.toHaveBeenCalled()
  focus.mockReturnValue(true)
  await leave()
  expect(select).toHaveBeenCalledWith(null)
})

it('says why a comment has to wait', async () => {
  const { doc, options, book } = workspace()
  const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
  book.input(doc.id, id, 'Why this greeting?')
  const { host, button } = await render(<Panel {...{ book, doc, options, select: vi.fn() }} active={id} />)
  expect(button('Post comment').disabled).toBe(false)
  const user = { id: 'q', author: 'user' as const, text: 'Hi', at: '' }
  await act(async () => {
    book.set(doc.id, { pending: { user, ai: true, controller: new AbortController(), conversationId: 'a' } })
  })
  expect(button('The assistant still works on this note').disabled).toBe(true)
  // It can wait for the owner for days.
  const failed = [{ id: 'r', threadId: id, prompt: 'Why?', at: '', error: 'The provider is busy.' }]
  const question = { id: 'ask', question: 'Which one?', answer: async () => true }
  await act(async () => {
    const { pending } = book.get(doc.id)
    book.set(doc.id, { pending: { ...pending!, question }, failed })
  })
  expect(button('Answer the assistant in the chat first').disabled).toBe(true)
  expect(host.textContent).toContain('waits for your answer in the chat')
  // The same for one that failed before.
  expect(button('Continue')).toMatchObject({
    disabled: true,
    title: 'Answer the assistant in the chat first',
  })
  // A server asks in the comment that it works for.
  await act(async () => {
    const { pending } = book.get(doc.id)
    book.set(doc.id, { pending: { ...pending!, conversationId: undefined, threadId: 'other' } })
  })
  expect(button('Answer the assistant in a comment first').disabled).toBe(true)
  expect(host.textContent).toContain('waits for your answer in another comment')
})

const sent = { id: 'run-user', author: 'user' as const, text: 'Why hello?', at: '2026-01-02T09:00:00Z' }
const names = (host: HTMLElement) =>
  [...host.querySelectorAll('.ai-thread-log .sr-only')].map((name) => name.textContent.split(',')[0])

it('shows a comment while it is still being saved', async () => {
  const { doc, options, book } = workspace()
  const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
  const { host } = await render(<Panel {...{ book, doc, options, select: vi.fn() }} active={id} />)
  await act(async () =>
    book.set(doc.id, {
      pending: { user: sent, ai: true, controller: new AbortController(), threadId: id },
    }),
  )
  expect(host.querySelector('.ai-thread-log')!.textContent).toContain('Why hello?')
})

it('shows an answer once, with its author from the start', async () => {
  const { doc, options, book } = workspace()
  const thread = { id: 't', from: 0, to: 5, quote: 'hello', status: 'open', messages: [sent] }
  const open = { ...doc, threads: [thread as unknown as Thread] }
  const panel = (doc: Document) => <Panel {...{ book, options, doc, select: vi.fn() }} active="t" />
  const { host, update } = await render(panel(open))
  const pending = { user: sent, ai: true, controller: new AbortController(), threadId: 't' }
  await act(async () => book.set(doc.id, { pending }))
  expect(names(host)).toEqual(['You'])
  await act(async () => book.set(doc.id, { pending: { ...pending, stream: 'A greeting.' } }))
  expect(names(host)).toEqual(['You', 'Assistant'])
  // The comment has the answer before the run is over.
  const answer = { id: 'run-ai', author: 'ai' as const, text: 'A greeting.', at: sent.at }
  await update(panel({ ...doc, threads: [{ ...open.threads[0], messages: [sent, answer] }] }))
  expect(names(host)).toEqual(['You', 'Assistant'])
  const log = host.querySelector('.ai-thread-log')!
  expect(log.textContent.split('A greeting.')).toHaveLength(2)
})

it('keeps the field for a reply while an answer changes the passage', async () => {
  const { doc, options, book } = workspace()
  const thread = { id: 't', from: 0, to: 5, quote: 'hello', status: 'open', messages: [sent] }
  const panel = (text: string, change: object) => (
    <Panel
      {...{ book, options, select: vi.fn() }}
      doc={{ ...doc, text, threads: [{ ...thread, ...change } as unknown as Thread] }}
      active="t"
    />
  )
  const { host, update } = await render(panel('hello world', {}))
  const input = field(host)!
  input.focus()
  const pending = { user: sent, ai: true, controller: new AbortController(), threadId: 't' }
  await act(async () => book.set(doc.id, { pending }))
  await update(panel('hi world', { status: 'detached' }))
  expect(host.textContent).not.toContain('Unattached')
  await update(panel('hi world', { to: 2, quote: 'hi' }))
  await act(async () => book.set(doc.id, { pending: undefined }))
  expect(document.activeElement).toBe(input)
  await update(panel('bye world', { to: 2, quote: 'hi', status: 'detached' }))
  expect(host.textContent).toContain('Unattached')
})

it('takes a comment by voice, and keeps it open for that', async () => {
  const { doc, options, book } = workspace()
  options.session.ai.voiceModel = 'speech'
  const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
  const select = vi.fn()
  const { host, button } = await render(<Panel {...{ book, doc, options, select }} active={id} />)
  const input = field(host)!
  // The browser asks the owner first.
  let allow!: () => void
  microphone.permission = new Promise((resolve) => (allow = resolve))
  await act(async () => button('Dictate').click())
  expect(document.activeElement).toBe(button('Stop dictation'))
  await act(async () => allow())
  await act(() => microphone.recorder.give('sound'))
  await act(async () => button('Stop dictation').click())
  await vi.waitFor(() => expect(input.textContent).toBe('two words'))
  expect(document.activeElement).toBe(input)
  expect(select).not.toHaveBeenCalled()
})

const message = (author: 'user' | 'ai', text: string) => ({
  id: text,
  author,
  text,
  at: '2026-05-06T09:00:00Z',
})
const saved = (fields: Partial<Thread>) =>
  ({ id: 't', from: 0, to: 5, quote: 'hello', visible: 'hello', status: 'open', ...fields }) as Thread

it('shows a comment in the panel as a row, which opens and closes with a click', async () => {
  const { doc, options, book } = workspace()
  const messages = [message('user', 'Why?'), message('ai', 'It is **polite**.')]
  const thread = saved({ messages })
  const open = { ...doc, threads: [thread] }
  const select = vi.fn()
  const { host, update } = await render(<Panel {...{ book, options, select }} doc={open} active={null} />)
  const row = () => host.querySelector<HTMLElement>('.ai-thread-row')!
  expect(row().getAttribute('aria-expanded')).toBe('false')
  expect(host.querySelector('.ai-quote')!.textContent).toBe('hello')
  expect(host.querySelector('.ai-thread-preview')!.textContent).toBe('It is polite.')
  expect(host.querySelector('small')!.textContent).toBe('2 messages')
  // Nothing else is there before it opens.
  expect(host.querySelector('.ai-thread-log, [role="textbox"], [aria-label="Resolve"]')).toBeNull()
  await act(async () => row().click())
  expect(select).toHaveBeenLastCalledWith(thread)

  await update(<Panel {...{ book, options, select }} doc={open} active="t" />)
  expect(row().getAttribute('aria-expanded')).toBe('true')
  expect(host.querySelector('.ai-thread-log')!.textContent).toContain('Why?')
  expect(host.querySelector('[aria-label="Resolve"]')).not.toBeNull()
  expect(document.activeElement).toBe(field(host))
  await act(async () => row().click())
  expect(select).toHaveBeenLastCalledWith(null)
})

it('lists what the assistant did for an answer, as the chat does', async () => {
  const { doc, options, book } = workspace()
  const messages = [
    message('user', 'Which are open?'),
    { ...message('ai', 'Two.'), at: '2026-05-06T09:00:07Z' },
  ]
  const open = { ...doc, threads: [saved({ messages })] }
  const panel = () => <Panel {...{ book, options, select: vi.fn() }} doc={open} active="t" />
  const { host } = await render(panel())
  expect(host.querySelector('.ai-did')).toBeNull()
  const server = { server: 'Tracker', tool: 'list_issues', arguments: '{}', status: 'done' as const }
  const activity = [{ kind: 'server' as const, text: 'Used', server }]
  await act(async () => book.addWork(doc.id, 'Two.', { activity, edits: [] }))
  const line = host.querySelector('.ai-did summary')!
  expect(line.textContent.trim()).toBe('Worked for 7 s')
  await act(async () => (line as HTMLElement).click())
  expect(host.querySelector('.ai-did li')!.textContent).toContain('list_issues of Tracker')
  expect(book.get(doc.id).unfolded).toEqual({ 'Two.': true })
  // What changed in this note shows once, below the answer.
  const changes = [{ before: 'hello', after: 'Hello' }]
  const wrote = ['Page.md', 'Plan.md'].map((path) => ({
    kind: 'write' as const,
    text: 'Edited',
    path,
    changes,
  }))
  const edits = [{ from: 0, to: 5, expected: 'hello', replacement: 'Hello' }]
  await act(async () => book.addWork(doc.id, 'Two.', { activity: wrote, edits }))
  expect(host.querySelectorAll('.ai-did .ai-show-edits')).toHaveLength(1)
  expect(host.querySelectorAll('.ai-show-edits')).toHaveLength(2)
})

it('says what was done also in a closed card beside the text, so that nothing moves when it opens', async () => {
  const { doc, options, book } = workspace()
  const open = { ...doc, threads: [saved({ messages: [message('user', 'Why?'), message('ai', 'So.')] })] }
  const activity = [{ kind: 'search' as const, text: 'Searched' }]
  book.addWork(doc.id, 'So.', { activity, edits: [] })
  const { host } = await render(
    <Panel {...{ book, options, select: vi.fn() }} doc={open} active={null} floating />,
  )
  expect(host.querySelector('.ai-card.is-active')).toBeNull()
  expect(host.querySelector('.ai-did summary')).not.toBeNull()
})

it('gives the focus back to the button when the search closes', async () => {
  const { doc, options, book } = workspace()
  const { host, button } = await render(<Panel {...{ book, options, doc }} active={null} select={vi.fn()} />)
  await act(async () => button('Search comments').click())
  const field = host.querySelector('.comments-search')!
  expect(document.activeElement).toBe(field)
  await act(
    async () =>
      void field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      ),
  )
  expect(field.isConnected).toBe(false)
  expect(document.activeElement).toBe(button('Search comments'))
})

it('finds a word whose accents are in another form', async () => {
  const { doc, options, book } = workspace()
  const mac = (text: string) => text.normalize('NFD')
  const threads = [
    saved({ id: 'said', messages: [message('user', mac('Eine Übung?'))] }),
    saved({ id: 'marked', quote: mac('Die Übung'), visible: 'marked', messages: [message('user', 'Why?')] }),
    saved({ id: 'other', messages: [message('user', 'Why?')] }),
  ]
  const { host, button } = await render(
    <Panel {...{ book, options }} doc={{ ...doc, threads }} active={null} select={vi.fn()} />,
  )
  await act(async () => button('Search comments').click())
  for (const words of ['übung', mac('Übung')]) {
    type(host.querySelector<HTMLInputElement>('.comments-search')!, words)
    expect(host.querySelectorAll('.ai-thread-row')).toHaveLength(2)
  }
})

it('tells in the row what the assistant does, and why there is no answer', async () => {
  const { doc, options, book } = workspace()
  const user = { ...message('user', 'Why?'), id: 'run-user' }
  const open = { ...doc, threads: [saved({ messages: [user] })] }
  const { host } = await render(<Panel {...{ book, options }} doc={open} select={vi.fn()} active={null} />)
  const preview = () => host.querySelector('.ai-thread-preview')!.textContent
  expect(preview()).toBe('Why?')
  const pending = { user, ai: true, controller: new AbortController(), threadId: 't' }
  await act(async () => book.set(doc.id, { pending }))
  expect(preview()).toBe('Thinking')
  await act(async () => book.set(doc.id, { pending: undefined, errors: { t: 'No connection' } }))
  expect(preview()).toBe('No connection')
})

it('keeps a comment in its place while the assistant replaces the passage', async () => {
  const { doc, options, book, editor } = workspace()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 600))
  Object.assign(editor, { coordsAt: () => new DOMRect(0, 120, 80, 20) })
  const user = message('user', 'Say it in French')
  const thread = saved({ messages: [user] })
  const props = { book, options, select: vi.fn(), floating: true }
  const { host, update } = await render(<Panel {...props} doc={{ ...doc, threads: [thread] }} active="t" />)
  const pending = { user, ai: true, controller: new AbortController(), threadId: 't' }
  await act(async () => book.set(doc.id, { pending }))
  const card = host.querySelector<HTMLElement>('.ai-card')!
  const input = field(host)
  expect(card.style.top).toBe('120px')

  // The note changes first. The comment gets its new passage after that.
  Object.assign(editor, { coordsAt: () => null })
  const between = { ...doc, text: 'bonjour world', threads: [{ ...thread, status: 'detached' as const }] }
  for (const active of ['t', null]) {
    await update(<Panel {...props} doc={between} active={active} />)
    expect(host.querySelector('.ai-card')).toBe(card)
    expect([card.style.top, card.style.visibility]).toEqual(['120px', ''])
    expect(card.textContent).not.toContain('Unattached')
    if (active) expect(field(host)).toBe(input)
  }
  vi.restoreAllMocks()
})

it('says when a comment was written, and asks before it deletes a thread', async () => {
  const { doc, options, book, vault } = workspace()
  const deleteThread = vi.fn(async () => {})
  // jsdom has no modal dialogs.
  HTMLElement.prototype.showPopover = () => {}
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  Object.assign(vault, { deleteThread })
  const at = new Date(new Date().getFullYear() - 1, 4, 6, 9).toISOString()
  const messages = [{ id: 'm', author: 'user' as const, text: 'Why?', at }]
  const thread = { id: 't', from: 0, to: 5, quote: 'hello', status: 'open', messages, updatedAt: at }
  const open = { ...doc, threads: [thread as unknown as Thread] }
  const { host, button } = await render(
    <Panel {...{ book, options }} doc={open} select={vi.fn()} active="t" />,
  )
  expect(host.querySelector('time')!.textContent).toContain(String(new Date(at).getFullYear()))
  await act(async () => button('Comment actions').click())
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (el) => el.textContent.trim() === 'Delete thread',
  )!
  await act(async () => item.click())
  expect(deleteThread).not.toHaveBeenCalled()
  const dialog = document.querySelector('dialog')!
  await act(async () => dialog.querySelector<HTMLElement>('.fn-destructive')!.click())
  expect(deleteThread).toHaveBeenCalledWith(open.threads[0])
  expect(document.querySelector('dialog[open]')).toBeNull()
})
