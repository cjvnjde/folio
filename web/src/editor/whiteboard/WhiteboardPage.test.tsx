// @vitest-environment jsdom
import '../testing/testDom'
import { EditorView } from '@codemirror/view'
import { useEffect } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Cover, FullView, type FileProps } from '../parts/fullView'
import { openWhiteboard, type Board } from './WhiteboardPage'
import type { Scene } from './whiteboardScene'

// The canvas itself is not what these tests are about.
const canvas = vi.hoisted(() => ({
  api: { updateScene: vi.fn() },
  scroll: undefined as ((x: number, y: number, zoom: { value: number }) => void) | undefined,
}))
vi.mock('@excalidraw/excalidraw', () => ({
  CaptureUpdateAction: {},
  hashElementsVersion: () => 0,
  Excalidraw: ({
    onExcalidrawAPI,
    onScrollChange,
  }: {
    onExcalidrawAPI: (api: object) => void
    onScrollChange: typeof canvas.scroll
  }) => {
    useEffect(() => {
      onExcalidrawAPI(canvas.api)
      canvas.scroll = onScrollChange
    }, [onExcalidrawAPI, onScrollChange])
    return null
  },
}))
vi.mock('./whiteboardStyle', () => ({ startingStyle: () => ({}) }))
vi.mock('./WhiteboardParts', () => ({ WhiteboardParts: () => null }))
const tools = vi.hoisted(() => ({ leave: undefined as (() => void) | undefined }))
vi.mock('./WhiteboardTools', () => ({
  WhiteboardTools: ({ view }: { view: FullView }) => {
    tools.leave = () => void view.leave!()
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
  const page = new Cover(view, 'canvas', 'Canvas')
  openWhiteboard(page, {
    scene,
    view: { x: 0, y: 0, zoom: 1 },
    autoFocus: true,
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

it('fits the drawing into a page that changes its size, until someone moves it', async () => {
  resized.clear()
  canvas.api.updateScene.mockClear()
  const page = new FullView('own', 'Canvas', () => ({}) as FileProps)
  page.open((element) => document.body.append(element))
  const move = vi.fn()
  let view = { x: 10, y: 20, zoom: 1 }
  openWhiteboard(page, {
    scene: { elements: [], files: {} },
    ...{ view, refit: () => view, autoFocus: false, move },
    ready() {},
    change() {},
    close: async () => {},
  } as unknown as Board)
  await vi.waitFor(() => expect(resized.size).toBe(1))
  const [resize] = resized
  view = { x: 10, y: 20, zoom: 0.5 }
  resize()
  expect(canvas.api.updateScene).toHaveBeenLastCalledWith(
    expect.objectContaining({ appState: { zoom: { value: 0.5 }, scrollX: -10, scrollY: -20 } }),
  )
  // Excalidraw tells about that as well, and it is nobody's choice.
  canvas.scroll!(-10, -20, { value: 0.5 })
  expect(move).not.toHaveBeenCalled()
  canvas.scroll!(-40, -20, { value: 0.5 })
  expect(move).toHaveBeenCalledExactlyOnceWith({ x: 40, y: 20, zoom: 0.5 })
  resize()
  expect(canvas.api.updateScene).toHaveBeenCalledOnce()
  page.gone()
})
