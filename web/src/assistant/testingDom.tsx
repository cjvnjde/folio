import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { onTestFinished, vi } from 'vitest'

// For tests of the assistant's components. They run in jsdom, which has no
// layout, so the parts of the browser that measure or scroll are stubs.
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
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

/** Shows a component on the page until the test ends. */
export async function render(element: ReactNode) {
  const host = document.body.appendChild(document.createElement('div'))
  host.className = 'document-area'
  const root = createRoot(host)
  onTestFinished(async () => {
    await act(async () => root.unmount())
    host.remove()
  })
  await act(async () => root.render(element))
  return {
    host,
    update: (next: ReactNode) => act(async () => root.render(next)),
    button: (name: string) =>
      [...host.querySelectorAll('button')].find((b) => (b.ariaLabel ?? b.textContent?.trim()) === name)!,
  }
}
