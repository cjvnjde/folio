// @vitest-environment jsdom
import '../testing/testDom'
import { EditorView } from '@codemirror/view'
import { useEffect } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { FullView } from '../parts/fullView'
import { openWhiteboard } from './WhiteboardPage'
import type { Scene } from './whiteboardScene'

// The canvas itself is not what these tests are about.
vi.mock('@excalidraw/excalidraw', () => ({
  CaptureUpdateAction: {},
  hashElementsVersion: () => 0,
  Excalidraw: ({ onExcalidrawAPI }: { onExcalidrawAPI: (api: object) => void }) => {
    useEffect(() => onExcalidrawAPI({}), [onExcalidrawAPI])
    return null
  },
}))
vi.mock('./whiteboardStyle', () => ({ startingStyle: () => ({}) }))
vi.mock('./WhiteboardParts', () => ({ WhiteboardParts: () => null }))
const tools = vi.hoisted(() => ({ leave: undefined as (() => void) | undefined }))
vi.mock('./WhiteboardTools', () => ({
  WhiteboardTools: ({ view }: { view: FullView }) => {
    tools.leave = () => void view.leave()
    return null
  },
}))

// jsdom has no sizes. The page hears through this when its note is gone.
const resized = new Set<() => void>()
vi.stubGlobal(
  'ResizeObserver',
  class {
    constructor(private readonly changed: () => void) {}
    observe() {
      resized.add(this.changed)
    }
    disconnect() {
      resized.delete(this.changed)
    }
  },
)

/** A canvas over a note, which this device can't save. */
function open() {
  const view = new EditorView({ parent: document.body })
  const close = vi.fn<(gone?: boolean) => Promise<void>>().mockRejectedValue(new Error('Too large'))
  const scene = { elements: [], files: {} } as unknown as Scene
  const page = new FullView(view, 'canvas', 'Canvas')
  openWhiteboard(page, {
    scene,
    view: { x: 0, y: 0, zoom: 1 },
    ready() {},
    change() {},
    move() {},
    close,
  })
  onTestFinished(() => {
    view.destroy()
    document.body.replaceChildren()
    tools.leave = undefined
  })
  return { view, close, page: page.element }
}

it('stays open when its toolbar leaves a canvas that can not be saved', async () => {
  const { close, page } = open()
  await vi.waitFor(() => expect(tools.leave).toBeDefined())
  tools.leave!()
  await vi.waitFor(() => expect(page.inert).toBe(false))
  expect(close).toHaveBeenCalledExactlyOnceWith()
})

it('says that nothing shows the canvas any more when another note takes the place of its note', () => {
  const { view, close, page } = open()
  view.dom.remove()
  for (const changed of resized) changed()
  expect(close).toHaveBeenCalledExactlyOnceWith(true)
  expect(page.isConnected).toBe(false)
})
