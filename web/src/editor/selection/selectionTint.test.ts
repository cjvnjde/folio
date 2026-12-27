// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from 'vitest'
import { openNote } from '../testing/testNote'

const file = '![[Paper.pdf]]'
const text = `One\n\n${file}\n\nTwo`

/** Opens a note with a file, which has a frame or shows only its name. */
async function open(framed: boolean) {
  const observers = new Map<Element, () => void>()
  const before = ResizeObserver
  onTestFinished(() => void vi.stubGlobal('ResizeObserver', before))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private changed: () => void) {}
      observe(element: Element) {
        observers.set(element, this.changed)
      }
      disconnect() {}
    },
  )
  const { view } = await openNote(text)
  const block = view.contentDOM.querySelector('.folio-rendered')!
  // jsdom only has the property.
  block.setAttribute('contenteditable', 'false')
  const frame = block.querySelector('.fr-frame')!
  let height = 24
  frame.getBoundingClientRect = () => new DOMRect(0, 0, 600, height)
  const boxes = framed ? [new DOMRect()] : []
  frame.querySelector('.fr-handles')!.getClientRects = () => boxes as unknown as DOMRectList
  return {
    select: (part: string) => {
      const anchor = text.indexOf(part)
      view.dispatch({ selection: { anchor, head: anchor + part.length } })
    },
    grow: (to: number) => {
      height = to
      observers.get(frame)!()
    },
    /** How high each tint is, once the page is drawn. */
    tints: async () => {
      await new Promise(requestAnimationFrame)
      return [...view.dom.querySelectorAll<HTMLElement>('.folio-tint')].map(({ style }) => style.height)
    },
  }
}

it('covers a block in a selection, and one that is selected alone if it has no frame', async () => {
  const pdf = await open(true)
  pdf.select(text)
  expect(await pdf.tints()).toEqual(['24px'])
  pdf.select(file)
  expect(await pdf.tints()).toEqual([])
  const named = await open(false)
  named.select(file)
  expect(await named.tints()).toEqual(['24px'])
})

it('grows with a block that keeps its place while its file loads', async () => {
  const { select, grow, tints } = await open(true)
  select(text)
  expect(await tints()).toEqual(['24px'])
  grow(499)
  expect(await tints()).toEqual(['499px'])
})
