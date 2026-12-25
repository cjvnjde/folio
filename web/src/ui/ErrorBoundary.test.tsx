// @vitest-environment jsdom
import { createPortal } from 'react-dom'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ErrorBoundary } from './ErrorBoundary'
import { render } from './testing'

function Broken(): never {
  throw new Error('No such kind of message')
}

// React reports the error that the page survives.
function quiet() {
  const reported = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => reported.mockRestore())
}

it('shows a message in place of a part that cannot be drawn, and leaves the rest', () => {
  quiet()
  const { host } = render(
    <main>
      <p>The note</p>
      <ErrorBoundary>
        <Broken />
      </ErrorBoundary>
    </main>,
  )
  expect(host.querySelector('p')?.textContent).toBe('The note')
  expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/Reload/)
})

it('puts the message of a part without a place where it is told to, and tells of it once', () => {
  quiet()
  const panel = document.body.appendChild(document.createElement('aside'))
  onTestFinished(() => panel.remove())
  const failed = vi.fn()
  const show = (to: Element | null) => (
    <ErrorBoundary failed={failed} place={(message) => to && createPortal(message, to)}>
      <Broken />
    </ErrorBoundary>
  )
  const { host, rerender } = render(show(null))
  expect(host.textContent).toBe('')
  expect(document.querySelector('[role="alert"]')).toBeNull()
  rerender(show(panel))
  expect(host.textContent).toBe('')
  expect(panel.querySelector('[role="alert"]')?.textContent).toMatch(/Reload/)
  expect(failed).toHaveBeenCalledTimes(1)
})
