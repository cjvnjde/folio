// @vitest-environment jsdom
import { act } from 'react'
import { Drawer } from '@base-ui/react/drawer'
import { expect, it, onTestFinished, vi } from 'vitest'
import { leavesEscape } from './leavesEscape'
import { render } from './testing'

it('passes Escape on to the app and leaves the drawer open', async () => {
  const change = vi.fn()
  const pressed = vi.fn((event: KeyboardEvent) => event.defaultPrevented)
  window.addEventListener('keydown', pressed)
  onTestFinished(() => window.removeEventListener('keydown', pressed))
  render(
    <Drawer.Root open modal={false} onOpenChange={(open, details) => leavesEscape(details) || change(open)}>
      <Drawer.Portal>
        <Drawer.Viewport>
          <Drawer.Popup>Files</Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>,
  )
  const popup = document.querySelector('[role="dialog"]')!
  await act(async () => {
    popup.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(change).not.toHaveBeenCalled()
  // Not prevented: useShortcuts skips a key that something else has used.
  expect(pressed).toHaveReturnedWith(false)
})
