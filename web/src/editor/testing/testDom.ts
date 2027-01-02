import { vi } from 'vitest'

// For tests that open an editor: what it needs from the browser that jsdom doesn't
// have. Nothing has a size there, so these tests say nothing about positions.

class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', Observer)
vi.stubGlobal('IntersectionObserver', Observer)
vi.stubGlobal(
  'Worker',
  class {
    postMessage() {}
    terminate() {}
  },
)
vi.stubGlobal('CSS', { escape: (text: string) => text })
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
// jsdom paces requestAnimationFrame to 16 ms; run frames on the next tick instead.
vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
  setTimeout(() => cb(performance.now()), 0),
)
vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
// React draws by itself, as it does in the app. A test that uses act turns this on.
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
Object.assign(Element.prototype, {
  scrollIntoView() {},
  getAnimations: () => [],
  animate() {},
  setPointerCapture() {},
})
Object.assign(HTMLMediaElement.prototype, { load() {}, pause() {} })
Object.assign(Range.prototype, {
  getClientRects: () => [],
  getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }),
})
