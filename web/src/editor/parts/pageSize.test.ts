// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { expect, it, onTestFinished, vi } from 'vitest'
import { followPageSize } from './pageSize'

it('moves the title with the text in the same frame when the page gets another size', () => {
  const observed: Element[] = []
  let resized = () => {}
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback
      }
      observe(element: Element) {
        observed.push(element)
      }
      disconnect() {}
    },
  )
  const view = new EditorView({ doc: 'Text', parent: document.body })
  onTestFinished(() => {
    view.destroy()
    vi.unstubAllGlobals()
  })
  const text = { left: 100, width: 700 }
  Object.defineProperties(view.contentDOM, {
    offsetLeft: { get: () => text.left },
    offsetWidth: { get: () => text.width },
  })
  const title = view.scrollDOM.appendChild(document.createElement('div'))
  onTestFinished(followPageSize(view, title))
  expect(title.style).toMatchObject({ left: '100px', width: '700px' })
  expect(observed).toContain(view.scrollDOM)
  Object.assign(text, { left: 60, width: 640 })
  resized()
  expect(title.style).toMatchObject({ left: '60px', width: '640px' })

  const setProperty = vi.spyOn(view.scrollDOM.style, 'setProperty')
  resized()
  expect(setProperty).not.toHaveBeenCalled()
})
