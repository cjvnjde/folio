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
    ask: (layout: BlockLayout) =>
      applyLayout(view, props, text, [{ from, to: from + quote.length, quote, layout }]),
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

  it('is the height of a board', async () => {
    const { ask, size } = await open('```folio-view\nlayout: board\n```', 'layout: board')
    expect(ask({ height: 400 })).toBe(true)
    for (const layout of [{ width: 400 }, { widthScale: 2 }, { fullWidth: true }])
      expect(ask(layout)).toBe(false)
    expect(size('view')).toEqual({ width: 0, height: 400 })
  })

  it.each(['layout: list', 'layout: ['])('is refused for a view with %j', async (settings) => {
    const { ask } = await open('```folio-view\n' + settings + '\n```', settings)
    expect(ask({ height: 400 })).toBe(false)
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

  it('can be both sides of what has no shape of its own', async () => {
    const { ask, size } = await open('![[Plan.excalidraw]]')
    expect(ask({ width: 500, height: 900 })).toBe(true)
    expect(size('embed')).toEqual({ width: 500, height: 900 })
  })
})
