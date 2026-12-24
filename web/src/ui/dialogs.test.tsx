// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { Modal } from './Modal'
import { render } from './testing'
import { notify, Toasts } from './Toasts'

// jsdom has no modal dialogs, popovers and animations.
class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', Observer)
let faded = () => {}
const showPopover = vi.fn()
HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}
HTMLDialogElement.prototype.close = function () {
  this.open = false
}
HTMLElement.prototype.showPopover = showPopover
Element.prototype.getAnimations = () => [
  { finished: new Promise<void>((resolve) => (faded = resolve)) } as unknown as Animation,
]
beforeEach(() => showPopover.mockClear())

const dialog = () => document.querySelector('dialog')

it('shows a closed dialog until it has faded, without blocking the page', async () => {
  const { unmount } = render(
    <Modal title="Trash" close={() => {}}>
      Empty
    </Modal>,
  )
  expect(dialog()!.open).toBe(true)
  unmount()
  await Promise.resolve()
  expect(dialog()).toMatchObject({ open: false, inert: true, popover: 'manual' })
  expect(dialog()!.textContent).toContain('Empty')
  expect(showPopover).toHaveBeenCalledTimes(1)
  faded()
  await vi.waitUntil(() => !dialog())
})

it('shows messages inside of an open dialog, and on the page again after it', async () => {
  const page = (open: boolean) => (
    <>
      {open && (
        <Modal title="Trash" close={() => {}}>
          Empty
        </Modal>
      )}
      <Toasts />
    </>
  )
  const { rerender } = render(page(true))
  await act(async () => notify('Restored'))
  expect(dialog()!.textContent).toContain('Restored')
  rerender(page(false))
  await Promise.resolve()
  expect(dialog()!.textContent).not.toContain('Restored')
  expect(document.body.textContent).toContain('Restored')
  faded()
  await vi.waitUntil(() => !dialog())
})
