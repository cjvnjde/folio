import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { onTestFinished, vi } from 'vitest'
import type { Document, Entry } from '../api'
import type { AssistantProps } from './types'

// What tests of the assistant's components share. They run in jsdom, which has
// no layout, so the parts of the browser that measure or scroll are stubs.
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

export const note = (text: string, fields: Partial<Document> = {}): Document => ({
  id: 'page',
  kind: 'note',
  path: 'Page.md',
  text,
  size: text.length,
  hash: 'h',
  revision: 1,
  threads: [],
  ...fields,
})

/** Everything a component of the assistant takes from the workspace around it. */
export function surroundings(doc: Document, entries: Entry[] = [doc]): AssistantProps {
  const editor = {
    getText: () => doc.text,
    getSelection: () => null,
    formats: () => [],
    coordsAt: () => null,
    highlightPassages: vi.fn(),
    jump: vi.fn(),
    focus: vi.fn(),
    watchLayout: () => () => {},
  }
  return {
    session: {
      trusted: false,
      uploadLimit: 1e6,
      assets: '',
      ai: {
        configured: true,
        endpoint: 'example.org',
        model: 'server',
        models: { server: [] },
        imageModel: '',
        imageModels: [],
      },
    },
    preferences: { enabled: true },
    vault: {
      doc,
      entries,
      online: true,
      assetURL: async () => '',
      read: async () => doc,
      flush: async () => {},
      sync: async () => {},
      thread: vi.fn(async () => {}),
    },
    editor: { current: editor },
    selection: null,
    rect: null,
    chatHost: null,
    commentsHost: null,
    minimized: false,
    setMinimized: vi.fn(),
    showChat: vi.fn(),
    hideChat: vi.fn(),
    showComments: vi.fn(),
    hideComments: vi.fn(),
    onTag: vi.fn(),
    onError: vi.fn(),
  } as unknown as AssistantProps
}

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
