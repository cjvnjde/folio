// @vitest-environment jsdom
import { redo, undo } from '@codemirror/commands'
import { describe, expect, it } from 'vitest'
import type { BlockLayout } from '../../api'
import { applyLayout } from './applyLayout'
import { sizesFor } from './layout'
import { openNote } from '../testing/testNote'
import type { EditorProps } from '../types'

const pictures = ['a.png', 'b.png'].map((path) => ({
  kind: 'asset',
  id: path,
  path,
  hash: path,
  revision: 1,
  size: 10,
}))

// Opens a note with one block, and gives it sizes the way an answer does.
async function open(source: string, quote = source) {
  const text = `Above\n\n${source}\n\nBelow`
  const props = {
    doc: { id: 'note', path: 'Note.md', text, threads: [] },
    entries: pictures,
    assetURL: async () => 'data:,',
  } as unknown as EditorProps
  const { view } = await openNote(text, props)
  const sizes = sizesFor.get(view)!
  const at = text.indexOf(source)
  const from = text.indexOf(quote)
  const block = view.contentDOM.querySelector<HTMLElement>('.folio-rendered')!
  return {
    view,
    sizes,
    block,
    ask: (...layouts: BlockLayout[]) =>
      applyLayout(
        view,
        props,
        layouts.map((layout) => ({ from, to: from + quote.length, quote, layout })),
      ),
    size: (kind: string) => {
      const { width, height, fullWidth } = sizes.get(at, kind, at + source.length) ?? {}
      return width === undefined ? undefined : { width, height, ...(fullWidth && { fullWidth }) }
    },
  }
}

describe('a size that the assistant asks for', () => {
  it('is one side of a picture, and the other follows', async () => {
    const { ask, size, view } = await open('![[a.png]]')
    expect(ask({ width: 500 })).toBe(true)
    expect(size('embed')).toEqual({ width: 500, height: 0 })
    expect(ask({ height: 300 })).toBe(true)
    expect(size('embed')).toEqual({ width: 0, height: 300 })
    expect(ask({ width: 400, height: 900 })).toBe(true)
    expect(size('embed')).toEqual({ width: 400, height: 0 })
    undo(view)
    expect(size('embed')).toEqual({ width: 0, height: 300 })
    redo(view)
    expect(ask({ reset: true })).toBe(true)
    expect(size('embed')).toBeUndefined()
  })

  it('is one height for all pictures of a row, whichever of them it is for', async () => {
    const row = '![](a.png) ![](b.png)'
    const { ask, size, sizes, view } = await open(row, '![](b.png)')
    expect(ask({ height: 300 })).toBe(true)
    expect(ask({ heightScale: 0.5 })).toBe(true)
    expect(size('gallery')).toEqual({ width: 0, height: 150 })
    // A picture that gets wider gets higher too.
    expect(ask({ widthScale: 1.2 })).toBe(true)
    expect(size('gallery')).toEqual({ width: 0, height: 180 })
    for (const layout of [{ width: 400 }, { fullWidth: true }]) expect(ask(layout)).toBe(false)
    expect(() => ask({ equalColumns: true })).toThrow('table column')
    for (const height of [150, 300, undefined]) {
      undo(view)
      expect(size('gallery')?.height).toBe(height)
    }
    // Without a chosen one, it is the height that the row was last seen with.
    sizes.measure(row, 200)
    expect(ask({ heightScale: 1.2 })).toBe(true)
    expect(size('gallery')).toEqual({ width: 0, height: 240 })
  })

  it('is the width and the height of a board, each on its own', async () => {
    const { ask, size, view } = await open('```folio-view\nlayout: board\n```', 'layout: board')
    view.scrollDOM.style.setProperty('--ed-full', '1200px')
    expect(ask({ height: 400 })).toBe(true)
    expect(size('view')).toEqual({ width: 0, height: 400 })
    expect(ask({ width: 900 })).toBe(true)
    expect(size('view')).toEqual({ width: 900, height: 400 })
    expect(ask({ fullWidth: true })).toBe(true)
    expect(size('view')).toEqual({ width: 1200, height: 400, fullWidth: true })
  })

  it('is only the width of another view, which has room for its buttons', async () => {
    const { ask, size } = await open('```folio-view\nlayout: list\n```', 'layout: list')
    for (const layout of [{ height: 400 }, { heightScale: 2 }, { width: 900, height: 400 }])
      expect(ask(layout)).toBe(false)
    expect(ask({ width: 900 })).toBe(true)
    expect(size('view')).toEqual({ width: 900, height: 0 })
    expect(ask({ width: 60 })).toBe(true)
    expect(size('view')).toEqual({ width: 300, height: 0 })
  })

  it('is refused for a view with a mistake in its settings', async () => {
    const { ask } = await open('```folio-view\nlayout: [\n```', 'layout: [')
    for (const layout of [{ height: 400 }, { width: 900 }]) expect(ask(layout)).toBe(false)
  })

  it('is refused for a sound or a plain file, which are one line', async () => {
    const { ask, size, block } = await open('![[a.png]]')
    // The styles hide the handles of those.
    block.querySelector<HTMLElement>('.fr-handles')!.style.display = 'none'
    expect(ask({ height: 300 })).toBe(false)
    expect(size('embed')).toBeUndefined()
  })

  it('leaves the rows of a CSV file as high as they are', async () => {
    const { ask, size, block } = await open('![[prices.csv]]')
    block.querySelector('.fr-frame')!.getBoundingClientRect = () => new DOMRect(0, 0, 200, 80)
    expect(ask({ width: 600 })).toBe(true)
    expect(size('embed')).toEqual({ width: 600, height: 0 })
    expect(ask({ height: 300 })).toBe(true)
    expect(size('embed')).toEqual({ width: 600, height: 300 })
  })

  it('is found again after the owner typed above, but not when there are two of them', async () => {
    const { ask, size, view } = await open('![[a.png]]')
    view.dispatch({ changes: { from: 0, insert: '😀 New line\n\n' } })
    expect(ask({ width: 500 })).toBe(true)
    undo(view)
    undo(view)
    expect(ask({ width: 500 })).toBe(true)
    expect(size('embed')).toEqual({ width: 500, height: 0 })
    view.dispatch({ changes: { from: 0, insert: '![[a.png]]\n\n' } })
    expect(ask({ width: 300 })).toBe(false)
  })

  it('can come in two steps, and the later one counts for its side', async () => {
    const { ask, size, view } = await open('![[Plan.excalidraw]]')
    expect(ask({ width: 500 }, { height: 400 })).toBe(true)
    expect(size('embed')).toEqual({ width: 500, height: 400 })
    expect(ask({ width: 300, height: 350 }, { width: 600 })).toBe(true)
    expect(size('embed')).toEqual({ width: 600, height: 350 })
    undo(view)
    expect(size('embed')).toEqual({ width: 500, height: 400 })
    expect(ask({ width: 300 }, { reset: true })).toBe(true)
    expect(size('embed')).toBeUndefined()
  })

  it('can be both sides of what has no shape of its own', async () => {
    const { ask, size } = await open('![[Plan.excalidraw]]')
    expect(ask({ width: 500, height: 900 })).toBe(true)
    expect(size('embed')).toEqual({ width: 500, height: 900 })
  })
})
