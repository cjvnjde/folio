// @vitest-environment jsdom
import { redo, undo, undoDepth } from '@codemirror/commands'
import type { Transaction } from '@codemirror/state'
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { blockMenus } from './blockMenu'
import { commitLayout, dimensions, widthStops } from './layout'
import { openNote } from '../testing/testNote'

describe('visual proposals', () => {
  const measured = { width: 900, height: 480 }
  it('can adjust height and equalize columns in one operation', () => {
    expect(dimensions({ heightScale: 1.5, equalColumns: true }, measured, undefined, 3)).toEqual({
      width: 0,
      height: 720,
      columns: [300, 300, 300],
    })
  })
  it('preserves full width across height changes until an explicit width is chosen', () => {
    const full = { ...measured, fullWidth: true, from: 0, to: 10, kind: 'image' }
    expect(dimensions({ height: 320 }, measured, full).fullWidth).toBe(true)
    expect(dimensions({ width: 640 }, measured, full).fullWidth).toBeUndefined()
  })
  it('keeps existing column proportions when widening a table', () => {
    expect(
      dimensions(
        { width: 1200 },
        measured,
        { ...measured, columns: [300, 600], from: 0, to: 12, kind: 'table' },
        2,
      ).columns,
    ).toEqual([400, 800])
  })
  it('rejects invalid column counts, non-table columns and oversized requests', () => {
    expect(() => dimensions({ columnWidths: [100] }, measured, undefined, 2)).toThrow()
    expect(() => dimensions({ equalColumns: true }, measured)).toThrow()
    expect(() => dimensions({ height: 1e7 }, measured)).toThrow()
  })
})

// Sizes are kept in the browser.
beforeEach(() => localStorage.clear())

const canvas = '![[Plan.excalidraw]]'

/** Opens a note with blocks that are 400 by 300 until they have another size. */
async function open(text = `One\n\n${canvas}\n\nTwo`, props = {}) {
  const { view } = await openNote(text, props)
  const block = (index = 0) => view.contentDOM.querySelectorAll<HTMLElement>('.folio-rendered')[index]
  const frame = (index?: number) => {
    const element = block(index).querySelector<HTMLElement>('.fr-frame')!
    const { style } = element
    const box = () => new DOMRect(0, 0, parseFloat(style.width) || 400, parseFloat(style.height) || 300)
    for (const one of [element, ...element.querySelectorAll('img')]) one.getBoundingClientRect = box
    return element
  }
  const mark = (index?: number) => frame(index).querySelector<HTMLElement>('.fr-se')!
  return {
    view,
    block,
    mark,
    shows: (index?: number) => {
      const { width, height } = frame(index).style
      return width && `${width} ${height}`
    },
    drag: (dx: number, dy: number, index?: number) => {
      const handle = mark(index)
      const send = (type: string, clientX: number, clientY: number) =>
        handle.dispatchEvent(
          new PointerEvent(type, { clientX, clientY, pointerId: 1, isPrimary: true, bubbles: true }),
        )
      send('pointerdown', 0, 0)
      send('pointermove', dx, dy)
      send('pointerup', dx, dy)
    },
    reset: () => mark().dispatchEvent(new MouseEvent('click', { detail: 2, bubbles: true })),
    press: (key: string, init: KeyboardEventInit = {}) =>
      mark().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })),
    remove: (index?: number) => blockMenus.get(block(index))!(block(index)).remove(),
  }
}

describe('a size that is dragged', () => {
  it('is a step to undo, apart from the text that is typed before and after it', async () => {
    const { view, drag, shows } = await open()
    const type = (insert: string) =>
      view.dispatch({ changes: { from: view.state.doc.length, insert }, userEvent: 'input.type' })
    const now = () => [view.state.doc.line(5).text, shows()]
    type('a')
    drag(100, 50)
    type('b')
    expect(now()).toEqual(['Twoab', '500px 350px'])
    const steps = [
      ['Twoa', '500px 350px'],
      ['Twoa', ''],
      ['Two', ''],
    ]
    for (const step of steps) {
      undo(view)
      expect(now()).toEqual(step)
    }
    redo(view)
    redo(view)
    expect(now()).toEqual(steps[0])
  })

  it('comes back when undo takes back a double click', async () => {
    const { view, drag, reset, shows } = await open()
    drag(100, 50)
    reset()
    expect(shows()).toBe('')
    undo(view)
    expect(shows()).toBe('500px 350px')
  })

  it('is no step when it is the same as before', async () => {
    const { view, drag, reset } = await open()
    reset()
    expect(undoDepth(view.state)).toBe(0)
    drag(100, 50)
    drag(0, 3)
    drag(0, -3)
    expect(undoDepth(view.state)).toBe(3)
    reset()
    reset()
    expect(undoDepth(view.state)).toBe(4)
  })

  it('gives the focus to the note, so that undo works at once', async () => {
    const { view, drag } = await open()
    const chat = document.body.appendChild(document.createElement('input'))
    onTestFinished(() => chat.remove())
    chat.focus()
    drag(2, 0)
    expect(document.activeElement).toBe(chat)
    drag(100, 50)
    expect(view.hasFocus).toBe(true)
  })
})

describe('a size that is set with the keys', () => {
  it('is one step for as long as the key is held', async () => {
    const { view, press, shows } = await open()
    press('ArrowRight')
    press('ArrowRight', { repeat: true })
    press('ArrowRight', { repeat: true })
    press('ArrowDown', { shiftKey: true })
    expect(shows()).toBe('424px 332px')
    undo(view)
    expect(shows()).toBe('424px 300px')
    undo(view)
    expect(shows()).toBe('')
    redo(view)
    expect(shows()).toBe('424px 300px')
  })

  it('can be undone while the handle keeps the focus', async () => {
    const { mark, press, shows } = await open()
    mark().focus()
    press('ArrowRight')
    expect(shows()).toBe('408px 300px')
    press('z', { ctrlKey: true })
    expect(shows()).toBe('')
    press('y', { ctrlKey: true })
    expect(shows()).toBe('408px 300px')
    expect(document.activeElement).toBe(mark())
  })
})

it('stays in view when undo changes it, and is shown when it is far away', async () => {
  const { view, drag } = await open()
  drag(100, 50)
  function scrolls(top: number) {
    view.scrollDOM.getBoundingClientRect = () => new DOMRect(0, top, 800, 600)
    let effects: Transaction['effects'] = []
    undo({ state: view.state, dispatch: (tr) => void ({ effects } = tr) })
    return effects.at(-1)!.value as { isSnapshot: boolean; range: { head: number } }
  }
  expect(scrolls(0)).toMatchObject({ isSnapshot: true })
  expect(scrolls(5000)).toMatchObject({ isSnapshot: false, range: { head: 'One\n\n'.length } })
})

it('comes back with a block that was deleted, and leaves the other blocks alone', async () => {
  const { view, drag, remove, shows } = await open(`${canvas}\n\n${canvas}\n\nEnd`)
  drag(100, 50)
  drag(-50, -50, 1)
  remove(0)
  expect(shows(0)).toBe('350px 250px')
  for (let i = 0; i < 2; i++) {
    undo(view)
    expect([shows(0), shows(1)]).toEqual(['500px 350px', '350px 250px'])
    redo(view)
    expect(shows(0)).toBe('350px 250px')
  }
})

it('goes along with a picture that is dragged elsewhere, and back with undo', async () => {
  const picture = '![[a.png]]'
  const entries = [{ kind: 'asset', id: 'a', path: 'a.png', hash: 'a', revision: 1, size: 10 }]
  const { view, block, drag, shows } = await open(`${picture}\n\n${picture}\n\nEnd`, {
    entries,
    assetURL: async () => 'data:,',
  })
  drag(100, 0)
  const size = shows(0)
  expect([size, shows(1)]).toEqual(['500px ', ''])
  const send = (target: EventTarget, type: string, clientY: number) =>
    target.dispatchEvent(new PointerEvent(type, { clientY, button: 0, pointerType: 'mouse', bubbles: true }))
  view.scrollDOM.getBoundingClientRect = () => new DOMRect(0, 0, 800, 6000)
  send(block(0).querySelector('.fr-picture')!, 'pointerdown', 0)
  send(window, 'pointermove', 5000)
  send(window, 'pointerup', 5000)
  const moved = `${picture}\n\nEnd\n\n${picture}`
  expect(view.state.doc.toString()).toBe(moved)
  expect([shows(0), shows(1)]).toEqual(['', size])
  undo(view)
  expect([shows(0), shows(1)]).toEqual([size, ''])
  redo(view)
  expect(view.state.doc.toString()).toBe(moved)
  expect([shows(0), shows(1)]).toEqual(['', size])
})

it('holds a drag at the widths of the other pictures and views in the note, not at its own', async () => {
  const list = '```folio-view\nlayout: list\n```'
  const text = ['![[a.png]]', '![[b.png]]', '```mermaid\npie\n```', '![[c.png]]', list].join('\n\n')
  const { view } = await openNote(text)
  Object.defineProperty(view.contentDOM, 'clientWidth', { value: 800 })
  const at = (source: string) => ({ from: text.indexOf(source), to: text.indexOf(source) + source.length })
  const size = (source: string, kind: string, width: number) => ({
    ...at(source),
    kind,
    size: { width, height: 0 },
  })
  commitLayout(view, [
    size('![[a.png]]', 'embed', 333),
    size('![[b.png]]', 'embed', 444),
    size('```mermaid\npie\n```', 'mermaid', 555),
    size(list, 'view', 950),
  ])
  const shares = [200, 267, 400, 533, 600, 800]
  const [a, , , c, d] = view.contentDOM.querySelectorAll<HTMLElement>('.fr-frame')
  expect(widthStops(view, a, at('![[a.png]]'))).toEqual([...shares, 444, 950])
  expect(widthStops(view, c, at('![[c.png]]'))).toEqual([...shares, 333, 444, 950])
  expect(widthStops(view, d, at(list))).toEqual([...shares, 333, 444])
})
