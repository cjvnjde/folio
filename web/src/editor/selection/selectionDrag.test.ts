// @vitest-environment jsdom
import { undo } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resizeBlock, sizesFor } from '../render/layout'
import { openNote } from '../testing/testNote'

beforeEach(() => localStorage.clear())

const note = (...lines: string[]) => lines.join('\n')
const table = note('| a |', '| - |', '| b |')
const tip = note('> [!TIP] Pack', '> Little room')

/** Opens a note where the part with this text is selected. */
async function open(text: string, part = '', props = {}) {
  const { view } = await openNote(text, props)
  const from = text.indexOf(part)
  view.dispatch({ selection: { anchor: from, head: from + part.length } })
  return view
}
const press = (view: EditorView, key: string, init: KeyboardEventInit = { altKey: true }) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  view.contentDOM.dispatchEvent(event)
  return event.defaultPrevented
}

describe('Alt with an arrow key', () => {
  it('moves the paragraph with the caret, each time as one step to undo', async () => {
    const view = await open(note('One', '', table, '', 'Two'))
    press(view, 'ArrowDown')
    expect(view.state.doc.toString()).toBe(note(table, '', 'One', '', 'Two'))
    press(view, 'ArrowDown')
    expect(view.state.doc.toString()).toBe(note(table, '', 'Two', '', 'One'))
    undo(view)
    expect(view.state.doc.toString()).toBe(note(table, '', 'One', '', 'Two'))
  })

  it('keeps the size of a block', async () => {
    const canvas = '![[Plan.excalidraw]]'
    const view = await open(note(canvas, '', 'One'), canvas)
    const size = { width: 500, height: 350 }
    view.dispatch({ effects: resizeBlock.of({ from: 0, to: canvas.length, kind: 'embed', size }) })
    const sizes = () => sizesFor.get(view)!.within({ from: 0, to: view.state.doc.length })
    expect(sizes()).toMatchObject([{ from: 0, ...size }])
    press(view, 'ArrowDown')
    expect(view.state.doc.toString()).toBe(note('One', '', canvas))
    expect(sizes()).toMatchObject([{ from: 5, ...size }])
    undo(view)
    expect(sizes()).toMatchObject([{ from: 0, ...size }])
  })

  it('leaves lines of code to the editor, and Source and a note that is only read alone', async () => {
    const code = note('```', 'x', 'y', '```', '', 'One')
    const inCode = await open(code, 'x')
    expect(press(inCode, 'ArrowDown')).toBe(false)
    // There is no other line above it.
    expect(press(inCode, 'ArrowUp')).toBe(true)
    expect(inCode.state.doc.toString()).toBe(code)
    const inSource = await open(note('One', '', 'Two'), 'One', { source: true })
    expect(press(inSource, 'ArrowDown')).toBe(false)
  })
})

describe('dragging the selection', () => {
  const text = note('One', '', tip, '', 'Two')
  /** Sends the pointer to the middle, or the lower end, of the line with this text. */
  function pointer(view: EditorView) {
    // All of the note is on the screen.
    view.scrollDOM.getBoundingClientRect = () => new DOMRect(0, 0, 800, 1000)
    const at = (line: string, part = 0.5) => {
      const { top, height } = view.lineBlockAt(view.state.doc.toString().indexOf(line))
      return { clientX: 0, clientY: view.documentTop + top + height * part }
    }
    const init = { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, pointerType: 'mouse' }
    const target = view.contentDOM.querySelector('.folio-taken')!
    return {
      target,
      down: (line: string) => {
        target.dispatchEvent(new PointerEvent('pointerdown', { ...init, ...at(line) }))
        target.dispatchEvent(new MouseEvent('mousedown', { ...init, ...at(line), detail: 1 }))
      },
      move: (line: string) =>
        window.dispatchEvent(new PointerEvent('pointermove', { ...init, ...at(line, 0.9) })),
      up: (line: string) =>
        window.dispatchEvent(new PointerEvent('pointerup', { ...init, ...at(line, 0.9) })),
    }
  }
  const line = () => document.querySelector('.folio-drop-line')

  it('moves the blocks to the marked place, as one step to undo', async () => {
    const view = await open(text, tip)
    const { down, move, up } = pointer(view)
    down('Little')
    expect(line()).toBeNull()
    move('Two')
    expect(line()).not.toBeNull()
    up('Two')
    expect(line()).toBeNull()
    expect(view.state.doc.toString()).toBe(note('One', '', 'Two', '', tip))
    undo(view)
    expect(view.state.doc.toString()).toBe(text)
  })

  it('is canceled with Escape', async () => {
    const view = await open(text, tip)
    const { down, move, up } = pointer(view)
    down('Little')
    move('Two')
    press(view, 'Escape', {})
    up('Two')
    expect(line()).toBeNull()
    expect(view.state.doc.toString()).toBe(text)
  })

  it('passes a plain click on, once the pointer is released', async () => {
    const view = await open(text, tip)
    const { target, down, up } = pointer(view)
    const pressed = vi.fn((event: Event) => event.stopPropagation())
    target.addEventListener('mousedown', pressed)
    down('Little')
    expect(pressed).not.toHaveBeenCalled()
    up('Little')
    expect(pressed).toHaveBeenCalledOnce()
    expect(view.state.doc.toString()).toBe(text)
  })
})
