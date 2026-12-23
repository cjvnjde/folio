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
  return found
}

it('finds the page and the heading of a link', () => {
  expect(click('<a href="/n/plan-abc123"><b>Plan</b></a>')).toEqual({ page: 'plan-abc123' })
  expect(click('<a href="/n/plan-abc123#next-steps">Plan</a>')).toEqual({
    page: 'plan-abc123',
    anchor: 'next-steps',
  })
  // The browser encodes what it shows in the address.
  expect(click('<a href="/n/plan-abc123#план">Plan</a>')).toMatchObject({ anchor: 'план' })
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
