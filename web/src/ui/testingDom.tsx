import { act, type ReactNode } from 'react'
import { vi } from 'vitest'
import { render as show } from './testing'

// For tests of larger components, such as a chat or the settings. They run in jsdom, which
// has no layout, so the parts of the browser that measure or scroll are stubs.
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
Range.prototype.getClientRects = () => [] as unknown as DOMRectList
Range.prototype.getBoundingClientRect = () => new DOMRect()
Object.defineProperty(HTMLIFrameElement.prototype, 'sandbox', { value: { add() {} } })

// Lets what the component loads arrive.
const settle = () => act(async () => {})

/** Shows a component on the page until the test ends. */
export async function render(element: ReactNode) {
  const { host, rerender } = show(element, 'document-area')
  await settle()
  return {
    host,
    update: async (next: ReactNode) => {
      rerender(next)
      await settle()
    },
    button: (name: string) =>
      [...host.querySelectorAll('button')].find((b) => (b.ariaLabel ?? b.textContent?.trim()) === name)!,
  }
}
