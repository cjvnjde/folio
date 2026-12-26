// @vitest-environment jsdom
import { act, createRef, useState, useSyncExternalStore } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { render } from '../ui/testingDom'
import { Composer } from './Composer'
import { workspace } from './testing'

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
      insertPassage={createRef()}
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

it('closes when the window loses the focus', async () => {
  const host = await chat()
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  await act(async () => window.dispatchEvent(new Event('blur')))
  await settle()
  expect(host.querySelector('iframe')).toBeNull()
})

/** A folded chat, whose answer nobody has seen yet. */
async function waiting() {
  const { doc, options, book } = workspace()
  const message = (author: 'user' | 'ai', text: string) => ({ id: author, author, text, at: '' })
  const messages = [message('user', 'Why?'), message('ai', 'Because.')]
  book.set(doc.id, { conversationId: 'c', conversations: [{ id: 'c', messages }], unread: ['c'] })
  const input = createRef<HTMLElement>()
  function Chat() {
    const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
    const [expanded, expand] = useState(false)
    return (
      <Composer
        {...{ book, page, doc, options, input, expanded, expand }}
        insertPassage={createRef()}
        close={vi.fn()}
      />
    )
  }
  const { host } = await render(<Chat />)
  const dot = () => host.querySelector('[aria-label="New answer"]')
  return { host, input, dot, unread: () => book.get(doc.id).unread }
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

it('closes when the focus moves to the note', async () => {
  const host = await chat()
  const editor = host.appendChild(document.createElement('textarea'))
  await act(async () => editor.focus())
  expect(host.querySelector('iframe')).toBeNull()
})
