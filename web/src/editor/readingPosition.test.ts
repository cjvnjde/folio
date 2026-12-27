// @vitest-environment jsdom
import { EditorState } from '@codemirror/state'
import { type BlockInfo, EditorView } from '@codemirror/view'
import { afterEach, expect, it, vi } from 'vitest'
import { placeOf, showPlace } from './readingPosition'
import { buffer } from './text/buffer'

let resized: () => void
vi.stubGlobal(
  'ResizeObserver',
  class {
    constructor(changed: () => void) {
      resized = changed
    }
    observe() {}
    disconnect() {
      resized = () => {}
    }
  },
)
afterEach(() => vi.restoreAllMocks())

// A note below a title of 100 pixels, in an editor that is 500 pixels high.
function note(heights: number[]) {
  const doc = heights.map((_, i) => `line ${i}`).join('\n')
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc, extensions: buffer }),
  })
  const blocks = () =>
    heights.map((height, i) => {
      const top = heights.slice(0, i).reduce((sum, height) => sum + height, 0)
      return { from: view.state.doc.line(i + 1).from, top, bottom: top + height } as BlockInfo
    })
  const scroller = view.scrollDOM
  Object.defineProperty(scroller, 'clientHeight', { value: 500 })
  vi.spyOn(view, 'documentTop', 'get').mockImplementation(() => 100 - scroller.scrollTop)
  vi.spyOn(view, 'viewportLineBlocks', 'get').mockImplementation(blocks)
  vi.spyOn(view, 'lineBlockAtHeight').mockImplementation(
    (height) => blocks().find((block) => block.bottom > height) ?? blocks()[0],
  )
  view.contentDOM.querySelectorAll('.cm-line').forEach((line, i) => {
    vi.spyOn(line, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, view.documentTop + blocks()[i].top),
    )
  })
  return view
}

it('shows a note at the same line again while the previews above it are still to come', () => {
  const left = note([20, 400, 20, 300, 20])
  left.scrollDOM.scrollTop = 100 + 300
  const place = placeOf(left)!
  expect(place).toEqual({ at: 'line 0\nline 1\n'.length, gap: 120 })

  const heights = [200, 20, 20, 20, 20]
  const again = note(heights)
  showPlace(again, place)
  const line = again.contentDOM.children[2]
  expect(line.getBoundingClientRect().top).toBe(120)
  heights[1] = 400
  resized()
  expect(line.getBoundingClientRect().top).toBe(120)
})

it('lets go of the line as soon as the reader does something', () => {
  const heights = [200, 200, 20]
  const view = note(heights)
  showPlace(view, { at: 14, gap: 50 })
  const { scrollTop } = view.scrollDOM
  window.dispatchEvent(new Event('wheel'))
  heights[0] = 500
  resized()
  expect(view.scrollDOM.scrollTop).toBe(scrollTop)
})

it('keeps the line that covers the whole editor, and nothing at the top of the note', () => {
  const view = note([20, 2000, 20])
  view.scrollDOM.scrollTop = 1000
  expect(placeOf(view)).toEqual({ at: 7, gap: -880 })
  view.scrollDOM.scrollTop = 0
  expect(placeOf(view)).toBeUndefined()
})
