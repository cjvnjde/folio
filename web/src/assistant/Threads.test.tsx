// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { expect, it, vi } from 'vitest'
import type { Document } from '../api'
import type { AssistantProps } from './types'
import { Book } from './book'
import { note, render, surroundings } from './testing'
import { Threads } from './Threads'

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
  const doc = note('hello world')
  const options = surroundings(doc)
  const book = new Book(options)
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
  const doc = note('hello world')
  const options = surroundings(doc)
  const book = new Book(options)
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
