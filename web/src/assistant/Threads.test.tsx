// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { expect, it, vi } from 'vitest'
import type { Document, Thread } from '../api'
import { render } from '../ui/testingDom'
import type { AssistantProps } from './types'
import type { Book } from './book'
import { workspace } from './testing'
import { Threads } from './Threads'
import { microphone } from '../voice/testing'

vi.mock('../api', async (original) => ({
  ...(await original<object>()),
  transcribe: vi.fn(async () => 'two words'),
}))
vi.mock('../voice/recorder', () => import('../voice/testing'))
vi.mock('../voice/sound', () => ({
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
}: {
  book: Book
  doc: Document
  options: AssistantProps
  active: string
  select: () => void
}) {
  const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
  return (
    <Threads
      {...{ book, doc, options, active, select, page }}
      floating={false}
      comment={vi.fn()}
      reattach={vi.fn()}
      close={vi.fn()}
    />
  )
}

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
  const input = host.querySelector('textarea')!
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
  const question = { id: 'ask', question: 'Which one?', answer: async () => true }
  await act(async () => {
    const { pending } = book.get(doc.id)
    book.set(doc.id, { pending: { ...pending!, question } })
  })
  expect(button('Answer the assistant in the chat first').disabled).toBe(true)
  expect(host.textContent).toContain('waits for your answer in the chat')
})

it('takes a comment by voice, and keeps it open for that', async () => {
  const { doc, options, book } = workspace()
  options.session.ai.voiceModel = 'speech'
  const id = book.newThread(doc, { from: 0, to: 5, quote: 'hello' })
  const select = vi.fn()
  const { host, button } = await render(<Panel {...{ book, doc, options, select }} active={id} />)
  const input = host.querySelector('textarea')!
  // The browser asks the owner first.
  let allow!: () => void
  microphone.permission = new Promise((resolve) => (allow = resolve))
  await act(async () => button('Dictate').click())
  expect(document.activeElement).toBe(button('Stop dictation'))
  await act(async () => allow())
  await act(() => microphone.recorder.give('sound'))
  await act(async () => button('Stop dictation').click())
  await vi.waitFor(() => expect(input.value).toBe('two words'))
  expect(document.activeElement).toBe(input)
  expect(select).not.toHaveBeenCalled()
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
