// @vitest-environment jsdom
import { ChangeSet } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { dragSize, edgeNear, mapSizes, PreviewSizes, resizable } from './resize'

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

  it('ignores perpendicular motion on side handles and supports tall, non-proportional diagrams', () => {
    const start = { width: 400, height: 300 }
    expect(dragSize(start, 'w', 120, 240, true)).toEqual({ width: 280, height: 300 })
    expect(dragSize(start, 'n', 120, -200, false)).toEqual({ width: 400, height: 500 })
    expect(dragSize(start, 'sw', -40, 2100, false)).toEqual({ width: 440, height: 2400 })
  })

  it('scales image corners proportionally even when dragging past the opposite side', () => {
    const start = { width: 400, height: 200 }
    expect(dragSize(start, 'ne', 5, -100, true)).toEqual({ width: 600, height: 300 })
    const small = dragSize(start, 'nw', 500, 300, true)
    expect(small.height).toBeGreaterThan(0)
    expect(small.width).toBe(2 * small.height)
  })
})

it('shows the grip of the edge or corner that the mouse is close to', () => {
  const box = (width: number, height: number) => ({ left: 100, top: 50, width, height }) as DOMRect
  const near = (x: number, y: number) => edgeNear(box(400, 300), 100 + x, 50 + y)
  expect(near(200, 150)).toBe('')
  expect(near(390, 150)).toBe('e')
  expect(near(200, 5)).toBe('n')
  expect(near(3, 290)).toBe('sw')
  // Its outer half lies outside.
  expect(near(405, 304)).toBe('se')
  // A low formula has no middle.
  expect(edgeNear(box(400, 40), 300, 65)).toBe('n')
  expect(edgeNear(box(400, 40), 300, 75)).toBe('s')
})

it('offers one grip while the mouse is close to it, and none to a finger or over a page', () => {
  const frame = document.createElement('span'),
    page = document.createElement('iframe')
  frame.append(page)
  frame.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300 }) as DOMRect
  resizable(frame, undefined, () => {})
  const move = (clientX: number, clientY: number, pointerType = 'mouse', target: Element = frame) => {
    target.dispatchEvent(new PointerEvent('pointermove', { clientX, clientY, pointerType, bubbles: true }))
    return [...frame.querySelectorAll<HTMLButtonElement>('.is-near')].map((grip) => grip.value)
  }
  expect(move(200, 150)).toEqual([])
  expect(move(395, 150)).toEqual(['e'])
  expect(move(395, 295)).toEqual(['se'])
  expect(move(200, 150)).toEqual([])
  expect(move(395, 295, 'touch')).toEqual([])
  expect(move(5, 150)).toEqual(['w'])
  expect(move(30, 150, 'mouse', page)).toEqual([])
  expect(move(5, 150)).toEqual(['w'])
  frame.dispatchEvent(new PointerEvent('pointerleave'))
  expect(frame.querySelector('.is-near')).toBeNull()
})

it('bounds very tall previews without reducing normal diagram sizes', () => {
  expect(dragSize({ width: 719, height: 300 }, 's', 0, 100000, false)).toEqual({ width: 719, height: 8192 })
})

it('remembers how far a gallery is scrolled when text is added above it', () => {
  const sizes = new PreviewSizes('note', 20)
  sizes.scrolled.set(10, 240)
  sizes.map(ChangeSet.of({ from: 0, insert: 'above\n' }, 20))
  expect(sizes.scrolled.get(16)).toBe(240)
  expect(sizes.scrolled.get(10)).toBeUndefined()
})
