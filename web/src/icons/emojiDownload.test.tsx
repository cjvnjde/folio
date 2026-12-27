// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { render } from '../ui/testing'
import { IconPicker } from './IconPicker'

vi.mock('./EmojiPicker', () => {
  throw new TypeError('Failed to fetch dynamically imported module')
})

it('keeps the page and offers a reload when the emoji cannot be downloaded', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const never = () => new Promise<never>(() => {})
  const vault = { entries: [], upload: never, trash: never, assetURL: never, online: true }
  const { host, unmount } = render(
    <main>
      <IconPicker painter={{}} icon="" select={() => {}} vault={vault} uploadLimit={1} onError={() => {}} />
    </main>,
  )
  const button = host.querySelector<HTMLElement>('[aria-label="Add icon"]')!
  await act(async () => button.click())
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/reload/))
  expect(document.querySelector('.icon-picker .icon-footer')).not.toBeNull()
  expect(host.querySelector('main')).not.toBeNull()
  unmount()
})
