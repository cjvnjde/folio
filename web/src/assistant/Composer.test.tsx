// @vitest-environment jsdom
import { act, createRef } from 'react'
import { expect, it, vi } from 'vitest'
import { Book } from './book'
import { Composer } from './Composer'
import { note, render, surroundings } from './testing'

async function chat() {
  const doc = note('hello')
  const options = surroundings(doc)
  const book = new Book(options)
  const answer = '```html-embed\n<button>1</button>\n```\n'
  book.set(doc.id, {
    conversationId: 'c',
    conversations: [{ id: 'c', messages: [{ id: 'a', author: 'ai', text: answer, at: '' }] }],
  })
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

it('closes when the window loses the focus', async () => {
  const host = await chat()
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  await act(async () => window.dispatchEvent(new Event('blur')))
  await settle()
  expect(host.querySelector('iframe')).toBeNull()
})

it('closes when the focus moves to the note', async () => {
  const host = await chat()
  const editor = host.appendChild(document.createElement('textarea'))
  await act(async () => editor.focus())
  expect(host.querySelector('iframe')).toBeNull()
})
