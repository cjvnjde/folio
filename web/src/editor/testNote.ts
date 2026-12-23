// Opens a note in Live Preview for tests that need the page, with the real
// Markdown renderer in place of its worker. Use it with the jsdom environment.
import { history } from '@codemirror/commands'
import { EditorState, Transaction } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { onTestFinished, vi } from 'vitest'
import { markdownSupport } from '../markdown/grammar'
import { buffer, BufferText, changesBetween, exact } from './buffer'
import { liveData } from './liveData'
import { preview } from './preview'
import { propertyDraft } from './PropertyTable'
import type { Job } from './renderer.worker'
import { threads } from './threads'
import type { EditorProps } from './types'

class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// Everything is on screen.
class VisibleObserver extends Observer {
  constructor(private changed: (entries: { isIntersecting: boolean }[], observer: unknown) => void) {
    super()
  }
  override observe() {
    queueMicrotask(() => this.changed([{ isIntersecting: true }], this))
  }
}

// What the renderer has instead of a window.
const scope = {
  location,
  onmessage: async (_: { data: Job }) => {},
  postMessage: (_: unknown) => {},
}

class RendererWorker {
  onmessage?: (event: { data: unknown }) => void
  async postMessage(data: Job) {
    scope.postMessage = (result) => this.onmessage?.({ data: result })
    await scope.onmessage({ data })
  }
  terminate() {}
}

// jsdom has no layout.
function fillInBrowser() {
  vi.stubGlobal('ResizeObserver', Observer)
  vi.stubGlobal('IntersectionObserver', VisibleObserver)
  vi.stubGlobal('Worker', RendererWorker)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  Element.prototype.scrollIntoView = () => {}
  Element.prototype.getAnimations = () => []
  Element.prototype.setPointerCapture = () => {}
}

fillInBrowser()
vi.stubGlobal('self', scope)
await import('./renderer.worker')

/** Resolves once every block has been drawn. */
export async function settled() {
  // A new block waits for the next frame to see whether it is on screen.
  for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame)
  await vi.waitUntil(() => !document.querySelector('[aria-busy]'))
  await new Promise((resolve) => setTimeout(resolve))
}

export async function openNote(text: string, props: Partial<EditorProps> = {}) {
  let current = {
    doc: { id: 'note', path: 'Note.md', text, revision: 1, threads: [] },
    source: false,
    revealMarkup: false,
    comments: true,
    dark: false,
    entries: [],
    onMediaComment: vi.fn(),
    onLink: vi.fn(),
    onTag: vi.fn(),
    onError: vi.fn(),
    ...props,
  } as unknown as EditorProps
  const read = () => current
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc: text,
      extensions: [
        buffer.init(() => new BufferText(text)),
        history(),
        threads(read),
        liveData,
        preview(read),
        markdownSupport,
        propertyDraft,
      ],
    }),
  })
  onTestFinished(() => {
    view.destroy()
    document.body.replaceChildren()
  })
  await settled()
  return {
    view,
    /** The note as it would be saved. */
    text: () => view.state.field(buffer).text,
    /** Replaces the text as a sync from another device does. */
    sync: (text: string) =>
      view.dispatch({
        changes: changesBetween(view.state.field(buffer).text, text),
        effects: exact.of(new BufferText(text)),
        annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
      }),
    /** Changes what the app passes to the editor. */
    update: (props: Partial<EditorProps>) => {
      current = { ...current, ...props }
    },
  }
}
