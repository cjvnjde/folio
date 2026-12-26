// @vitest-environment jsdom
import { ChangeSet } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { mapSizes, PreviewSizes } from './resize'

describe('rendered previews', () => {
  it('keeps the surviving duplicate image’s dimensions when deleting the first occurrence', () => {
    const image = '![[photo.jpg]]'
    const first = { from: 0, to: image.length, kind: 'embed', width: 96, height: 64 }
    const from = image.length + 1
    const second = { ...first, from, to: from + image.length, width: 480, height: 320 }
    const remove = ChangeSet.of({ from: 0, to: from }, second.to)
    expect(mapSizes([first, second], remove)).toEqual([{ ...first, width: 480, height: 320 }])
  })

  it('keeps a resized diagram attached across edits before, inside, and just after it', () => {
    const diagram = '```mermaid\ngraph TD\nA-->B\n```'
    const size = { from: 0, to: diagram.length, kind: 'mermaid', width: 500, height: 1400 }
    const edits = ChangeSet.of(
      [
        { from: 0, insert: 'title\n' },
        { from: diagram.indexOf('B'), insert: 'next' },
        { from: diagram.length, insert: '\nmore' },
      ],
      diagram.length,
    )
    expect(mapSizes([size], edits)).toEqual([{ ...size, from: 6, to: diagram.length + 10 }])
  })
})

describe('the size of a row of pictures', () => {
  const row = { from: 0, to: 23, kind: 'gallery', width: 0, height: 300 }
  const heights = (sizes: PreviewSizes, to: number) => sizes.get(0, 'gallery', to)?.height

  it('stays with the row when a picture is put in front of it', () => {
    const sizes = new PreviewSizes('front', 23)
    sizes.set(row.from, row.to, row.kind, row)
    sizes.map(ChangeSet.of({ from: 0, insert: '![c](c.png) ' }, 23))
    expect(heights(sizes, 35)).toBe(300)
    sizes.set(0, 35, 'gallery', { width: 0, height: 200 })
    expect(heights(sizes, 35)).toBe(200)
    sizes.set(0, 35, 'gallery')
    expect(heights(sizes, 35)).toBeUndefined()
  })

  it('leaves alone the size that a picture has without the others', () => {
    const sizes = new PreviewSizes('alone', 23)
    sizes.set(0, 11, 'embed', { width: 200, height: 0 })
    sizes.set(row.from, row.to, row.kind, row)
    sizes.map(ChangeSet.of({ from: 11, to: 23 }, 23))
    expect(sizes.get(0, 'embed')?.width).toBe(200)
  })
})

it('remembers how far a gallery is scrolled when text is added above it', () => {
  const sizes = new PreviewSizes('note', 20)
  sizes.scrolled.set(10, 240)
  sizes.map(ChangeSet.of({ from: 0, insert: 'above\n' }, 20))
  expect(sizes.scrolled.get(16)).toBe(240)
  expect(sizes.scrolled.get(10)).toBeUndefined()
})

it('keeps the places of blocks free when their note opens again', () => {
  const view = '```folio-view\nlayout: board\n```'
  new PreviewSizes('trips', 100).measure(view, 270)
  expect(new PreviewSizes('trips', 100).measure(view)).toBe(270)
  // The same block can show something else in another note.
  expect(new PreviewSizes('plans', 100).measure(view)).toBeUndefined()
})
