// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { Modal } from './Modal'
import { render } from './testing'
import { notify, notifyWhile, offer, Toasts } from './Toasts'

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

const waiting = (text: string, waits: boolean) => (
  <Modal title="Search" close={() => {}} waits={waits}>
    <input data-focus />
    {text}
  </Modal>
)
const isHidden = () => dialog()!.classList.contains('is-waiting')

it('appears with what it waits for', async () => {
  const { rerender, unmount } = render(waiting('', true))
  // What is typed meanwhile already goes into it.
  expect([isHidden(), document.activeElement?.tagName]).toEqual([true, 'INPUT'])
  rerender(waiting('Two notes', false))
  expect(isHidden()).toBe(false)
  // It never goes away again to wait for something else.
  rerender(waiting('', true))
  expect(isHidden()).toBe(false)
  unmount()
  await Promise.resolve()
  faded()
  await vi.waitUntil(() => !dialog())
})

it('appears without it when that takes long', async () => {
  vi.useFakeTimers()
  const { unmount } = render(waiting('', true))
  expect(isHidden()).toBe(true)
  act(() => void vi.advanceTimersByTime(1000))
  vi.useRealTimers()
  expect(isHidden()).toBe(false)
  unmount()
  await Promise.resolve()
  faded()
  await vi.waitUntil(() => !dialog())
})

it('stays open when a file selector in it closes without a file', async () => {
  const close = vi.fn()
  const { unmount } = render(
    <Modal title="Settings" close={close}>
      <input type="file" />
    </Modal>,
  )
  const cancel = (target: Element) =>
    act(() => void target.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true })))
  cancel(document.querySelector('input')!)
  expect(close).not.toHaveBeenCalled()
  cancel(dialog()!)
  expect(close).toHaveBeenCalledOnce()
  unmount()
  await Promise.resolve()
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

it('shows a message while something slow goes on, and none for what is quick', async () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  render(<Toasts />)
  const shown = () => document.querySelector('.toast:not([data-ending-style])')?.textContent ?? ''
  await act(async () => expect(await notifyWhile('Working…', Promise.resolve(1))).toBe(1))
  await act(async () => vi.advanceTimersByTime(2000))
  expect(shown()).toBe('')
  let done = () => {}
  const work = notifyWhile('Working…', new Promise<void>((resolve) => (done = resolve)))
  await act(async () => vi.advanceTimersByTime(60_000))
  expect(shown()).toBe('Working…')
  await act(async () => {
    done()
    await work
  })
  expect(shown()).toBe('')
})

it('keeps the message for the next step until it is used', async () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  render(<Toasts />)
  const next = vi.fn()
  await act(async () => offer('It is ready.', 'Share', next))
  await act(async () => vi.advanceTimersByTime(60_000))
  const button = document.querySelector<HTMLElement>('.toast-action')!
  expect(button.textContent).toBe('Share')
  await act(async () => button.click())
  expect(next).toHaveBeenCalledOnce()
})
