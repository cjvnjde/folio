// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { render } from '../ui/testing'
import { clickedPage } from './pageLink'

function click(link: string, init: MouseEventInit = {}) {
  let found: ReturnType<typeof clickedPage>
  const { host, unmount } = render(
    <div
      onClick={(event) => {
        found = clickedPage(event)
        event.preventDefault()
      }}
      dangerouslySetInnerHTML={{ __html: link }}
    />,
  )
  const target = host.querySelector('b') ?? host.querySelector('a')!
  target.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, ...init }))
  unmount()
  if (!found || !('element' in found)) return found
  const { element, ...rest } = found
  expect(element?.matches('a')).toBe(true)
  return rest
}

it('finds the page and the heading of a link', () => {
  expect(click('<a href="/n/plan-abc123"><b>Plan</b></a>')).toEqual({
    page: 'plan-abc123',
    from: 'note',
  })
  expect(click('<a href="/n/plan-abc123#next-steps">Plan</a>')).toEqual({
    page: 'plan-abc123',
    anchor: 'next-steps',
    from: 'note',
  })
  // The browser encodes what it shows in the address.
  expect(click('<a href="/n/plan-abc123#план">Plan</a>')).toMatchObject({ anchor: 'план' })
})

it('knows what a source label in the chat cites', () => {
  const label = '<a href="/n/paper-abc123#page=3" data-quote="They forgot half of it">Paper</a>'
  expect(click(`<div class="ai-composer">${label}</div>`)).toEqual({
    page: 'paper-abc123',
    anchor: 'page=3',
    words: 'They forgot half of it',
    from: 'chat',
  })
})

it('knows the links of a comment from those of the chat', () => {
  const link = '<a href="/n/plan-abc123">Plan</a>'
  expect(click(`<div class="ai-card">${link}</div>`)).toMatchObject({ from: 'comment' })
  expect(click(`<div class="ai-composer">${link}</div>`)).toMatchObject({ from: 'chat' })
})

it('knows a link to a chat', () => {
  expect(click('<a href="/chat/a1-b2">Chat</a>')).toEqual({ chat: { id: 'a1-b2' } })
  expect(click('<a href="/n/note-1#chat-a1-b2">Chat</a>')).toEqual({
    chat: { id: 'a1-b2', documentId: 'note-1' },
  })
  expect(click('<a href="/chat/a1-b2?note=note-1">Chat</a>')).toEqual({
    chat: { id: 'a1-b2', documentId: 'note-1' },
  })
  expect(click('<a href="/chat/a1-b2">Chat</a>', { metaKey: true })).toBeUndefined()
})

it('leaves everything else to the browser', () => {
  expect(click('<a href="/n/plan-abc123">Plan</a>', { ctrlKey: true })).toBeUndefined()
  expect(click('<a href="/n/plan-abc123">Plan</a>', { button: 1 })).toBeUndefined()
  expect(click('<a href="/n/plan-abc123" target="_blank">Plan</a>')).toBeUndefined()
  expect(click('<a href="/n/plan-abc123" download>Plan</a>')).toBeUndefined()
  expect(click('<a href="/api/files/1">File</a>')).toBeUndefined()
  expect(click('<a href="https://example.com/n/plan-abc123">Plan</a>')).toBeUndefined()
  expect(click('<b>Plan</b>')).toBeUndefined()
})
