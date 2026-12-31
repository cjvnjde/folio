import { act, type ReactNode } from 'react'
import { onTestFinished, vi } from 'vitest'
import { render as show } from './testing'

// For tests of larger components, such as a chat or the settings. They run in jsdom, which
// has no layout, so the parts of the browser that measure, scroll or move are stubs.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
Element.prototype.scrollIntoView = () => {}
Element.prototype.getAnimations = () => []
Element.prototype.animate = () => ({ cancel() {} }) as Animation
Range.prototype.getClientRects = () => [] as unknown as DOMRectList
Range.prototype.getBoundingClientRect = () => new DOMRect()
Object.defineProperty(HTMLIFrameElement.prototype, 'sandbox', { value: { add() {} } })

// Lets what the component loads arrive.
const settle = () => act(async () => {})

/** Shows a component on the page until the test ends. */
export async function render(element: ReactNode) {
  const { host, rerender } = show(element, 'document-area')
  const update = async (next: ReactNode) => {
    rerender(next)
    await settle()
  }
  await settle()
  // An editor removes what React draws inside of it a moment later.
  onTestFinished(() => update(null))
  return {
    host,
    update,
    button: (name: string) =>
      [...host.querySelectorAll('button')].find((b) => (b.ariaLabel ?? b.textContent?.trim()) === name)!,
  }
}

/** jsdom has no dialogs. Those of a test file open at once, and go without motion. */
export function giveDialogs() {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  HTMLElement.prototype.showPopover = () => {}
}
