// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { render } from '../ui/testing'
import { EmojiPicker } from './EmojiPicker'

it('keeps the caret in the search when a category is chosen', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const { host, unmount } = render(<EmojiPicker icon="" select={() => {}} />)
  const category = host.querySelector<HTMLElement>('[aria-label="Animals and nature"]')!
  // The browser moves the focus on a press, unless that is prevented.
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  await act(async () => category.dispatchEvent(press))
  expect(press.defaultPrevented).toBe(true)
  await act(async () => category.click())
  expect(category.getAttribute('aria-pressed')).toBe('true')
  expect(document.activeElement).toBe(host.querySelector('[aria-label="Search emoji"]'))
  unmount()
})
