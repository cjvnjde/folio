// @vitest-environment jsdom
import { completionStatus, currentCompletions } from '@codemirror/autocomplete'
import { redo, undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Entry } from '../../api'
import { leaveFields } from '../../lib/leaving'
import { commitLayout, sizesFor } from '../render/layout'
import { redraw } from '../text/reveal'
import editorCss from '../editor.css?raw'
import render from '../render/render.css?raw'
import css from './table.css?raw'
import { openNote, settled } from '../testing/testNote'
import { formatSelection } from '../typing/format'
import type { Format } from '../types'
import { selectedCells } from './tableSelection'

// Sizes are kept in the browser.
beforeEach(() => localStorage.clear())

async function openTable(text: string, props = {}) {
  const note = await openNote(text, props)
  return { ...note, table: () => note.view.contentDOM.querySelector('table')! }
}

function press(target: Element, key: string, init: KeyboardEventInit = {}) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
}
const click = (target: Element) =>
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
// What has the focus while a cell is written, and its editor.
const field = () => document.querySelector<HTMLElement>('.fr-cell-editor .cm-content')
const editor = () => EditorView.findFromDOM(field()!)!
const value = () => field() && editor().state.doc.toString()
const caret = () => editor().state.selection.main.head
function type(text: string) {
  editor().dispatch({
    changes: { from: 0, to: editor().state.doc.length, insert: text },
    selection: { anchor: text.length },
  })
}
/** Types these keys one by one, as somebody does. */
function write(keys: string) {
  for (const key of keys)
    editor().dispatch({ ...editor().state.replaceSelection(key), userEvent: 'input.type' })
}

const standIn = () => document.querySelector<HTMLTextAreaElement>('.fr-cell-stand-in')

const plain = '| Name | N |\n| --- | --- |\n| a | 1 |\n| b | 2 |\n\nafter'

it('keeps the options of a column above what leads to the toolbar', async () => {
  const sheet = document.head.appendChild(document.createElement('style'))
  onTestFinished(() => sheet.remove())
  sheet.textContent = render + css
  const { table } = await openTable(plain)
  click(table().rows[1].cells[1])
  const layer = (element: Element) => Number(getComputedStyle(element).zIndex)
  const tools = table().closest('.fr-frame')!.querySelector(':scope > .fr-block-tools')!
  expect(layer(tools)).toBeGreaterThan(0)
  expect(layer(table().querySelector('.fr-column-options')!)).toBeGreaterThan(layer(tools))
})

it('lets wheel scrolling chain out of a focused cell to the note', async () => {
  const sheet = document.head.appendChild(document.createElement('style'))
  onTestFinished(() => sheet.remove())
  sheet.textContent = editorCss + css
  const { view, table } = await openTable(plain)
  view.dom.parentElement!.classList.add('folio-editor')
  click(table().rows[1].cells[0])
  expect(getComputedStyle(editor().scrollDOM).overscrollBehavior).toBe('auto')
})

describe('text typed before the table is drawn again', () => {
  function keys(text: string) {
    standIn()!.value += text
    standIn()!.dispatchEvent(new Event('input', { bubbles: true }))
  }

  it('goes into the row that Tab has added', async () => {
    const { table, text } = await openTable(plain)
    click(table().rows[2].cells[1])
    press(field()!, 'Tab')
    expect(document.activeElement).toBe(standIn())
    keys('Mi')
    await settled()
    expect(standIn()).toBeNull()
    expect(value()).toBe('Mi')
    expect(caret()).toBe(2)
    press(field()!, 'Enter')
    expect(text()).toBe(plain.replace('| b | 2 |', '| b | 2 |\n| Mi |  |'))
  })

  it('edits the selected cell', async () => {
    const { table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    type('**bold**')
    press(field()!, 'Enter')
    keys('x')
    await settled()
    expect(value()).toBe('x')
    press(field()!, 'Enter')
    expect(text()).toBe(plain.replace('| a |', '| **bold** |').replace('| b |', '| x |'))
  })

  it('is saved when something else takes the focus', async () => {
    const { table, text } = await openTable(plain)
    const other = document.body.appendChild(document.createElement('input'))
    onTestFinished(() => other.remove())
    click(table().rows[2].cells[1])
    press(field()!, 'Tab')
    keys('Milk')
    other.focus()
    await settled()
    expect(text()).toBe(plain.replace('| b | 2 |', '| b | 2 |\n| Milk |  |'))
    expect(document.activeElement).toBe(other)
  })

  it('keeps a cell selected when undo removes the row', async () => {
    const { table, text } = await openTable(plain)
    click(table().rows[2].cells[1])
    press(field()!, 'Tab')
    await settled()
    press(field()!, 'Escape')
    press(document.activeElement!, 'z', { metaKey: true })
    expect(text()).toBe(plain)
    await settled()
    expect(document.activeElement).toBe(table().rows[2].cells[0])
  })
})

describe('a new row', () => {
  it('leaves the line endings of the others alone', async () => {
    const mixed = '| Name | N |\r\n| --- | --- |\n| a | 1 |\r\n| b | 2 |\n\nafter'
    const { view, table, text } = await openTable(mixed)
    click(table().rows[2].cells[1])
    press(field()!, 'Tab')
    expect(text()).toBe(mixed.replace('| b | 2 |', '| b | 2 |\r\n|  |  |'))
    undo(view)
    expect(text()).toBe(mixed)
  })

  it('is selected in a table without outer pipes', async () => {
    const { table, text } = await openTable('Name | N\n--- | ---\na | 1')
    click(table().rows[1].cells[1])
    press(field()!, 'Tab')
    await settled()
    expect(text()).toBe('Name | N\n--- | ---\na | 1\n|  |  |')
    expect(field()?.closest('tr')).toBe(table().rows[2])
  })

  it('gets what is typed after Tab in a table with one column', async () => {
    const one = '| Task |\n| --- |\n| a |\n| b |\n\nafter'
    const { table, text } = await openTable(one)
    click(table().rows[2].cells[0])
    press(field()!, 'Tab')
    await settled()
    expect(field()?.closest('tr')).toBe(table().rows[3])
    type('new')
    press(field()!, 'Enter')
    expect(text()).toBe(one.replace('| b |', '| b |\n| new |'))
  })
})

it('hands the caret back to the text when a table cannot be drawn', async () => {
  const { view, table, text } = await openTable(plain)
  click(table().rows[2].cells[1])
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  press(field()!, 'Tab')
  standIn()!.value = 'Milk'
  standIn()!.dispatchEvent(new Event('input', { bubbles: true }))
  vi.advanceTimersByTime(5000)
  expect(standIn()).toBeNull()
  expect(view.hasFocus).toBe(true)
  expect(text()).toBe(plain.replace('| b | 2 |', '| b | 2 |\n| Milk |  |'))
})

describe('text typed in a cell', () => {
  it('is saved when the focus leaves the cell', async () => {
    const { table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    type('typed')
    field()!.blur()
    await settled()
    expect(text()).toBe(plain.replace('| a |', '| typed |'))
  })

  it('is one step to undo', async () => {
    const { view, table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    type('typed')
    press(field()!, 'Enter')
    undo(view)
    expect(text()).toBe(plain)
  })

  it.each([
    ['another row of the table', '| b |', '| changed |'],
    ['the rows above it', '| a |', '| new | 0 |\n| a |'],
    [
      'the columns before it',
      '| Name | N |\n| --- | --- |\n| a |',
      '| Id | Name | N |\n| --- | --- | --- |\n| 7 | a |',
    ],
    ['the text right before the table', '| Name |', 'Intro\n\n| Name |'],
  ])('survives a change of %s on another device', async (_, before, after) => {
    const { sync, table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    type('typed')
    editor().dispatch({ selection: { anchor: 2 } })
    sync(plain.replace(before, after))
    await settled()
    expect(text()).toBe(plain.replace(before, after).replace('| a |', '| typed |'))
    // Typing goes on in the same cell.
    expect(value()).toBe('typed')
    expect(caret()).toBe(2)
    expect(field()?.closest('td')?.nextElementSibling?.textContent).toBe('1')
  })

  it('wins over a change of the same cell on another device', async () => {
    const { sync, table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    type('typed')
    sync(plain.replace('| a |', '| other |'))
    await settled()
    expect(text()).toBe(plain.replace('| a |', '| typed |'))
  })

  it('does not take back a change from another device if nothing was typed', async () => {
    const { sync, table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    sync(plain.replace('| a |', '| other |'))
    await settled()
    expect(value()).toBe('other')
    field()!.blur()
    await settled()
    expect(text()).toBe(plain.replace('| a |', '| other |'))
  })

  it('is not written into another row after its own was deleted', async () => {
    const { sync, table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    type('typed')
    sync(plain.replace('| a | 1 |\n', ''))
    await settled()
    expect(text()).toBe(plain.replace('| a | 1 |\n', ''))
  })

  it('finds its cell in a table that was rewritten', async () => {
    const { view, table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    type('typed')
    const rewritten = '| Name | Count |\n|---|---|\n| a | 1 |\n| c | 3 |'
    view.dispatch({ changes: { from: 0, to: plain.indexOf('\n\n'), insert: rewritten } })
    await settled()
    expect(text()).toBe(rewritten.replace('| a |', '| typed |') + '\n\nafter')
  })

  it('is saved when the table is no longer drawn', async () => {
    const { view, table, text, update } = await openTable(plain)
    click(table().rows[1].cells[0])
    type('typed')
    update({ source: true })
    view.dispatch({ effects: redraw.of(null) })
    expect(table()).toBeNull()
    await settled()
    expect(text()).toBe(plain.replace('| a |', '| typed |'))
  })

  it('is saved when the note is left', async () => {
    const { table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    type('typed')
    leaveFields()
    expect(text()).toBe(plain.replace('| a |', '| typed |'))
  })

  it('is saved when the app goes to the background, and the cell stays open', async () => {
    const { table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    type('typed')
    leaveFields(true)
    expect(text()).toBe(plain.replace('| a |', '| typed |'))
    await settled()
    expect(value()).toBe('typed')
  })

  it('is saved before a link in the table opens another page', async () => {
    const source = plain.replace('| b |', '| [[Other]] |')
    let saved = ''
    const { table, text } = await openTable(source, { onLink: () => (saved = text()) })
    click(table().rows[1].cells[0])
    type('typed')
    click(table().rows[2].cells[0].querySelector('.fr-link')!)
    expect(saved).toBe(source.replace('| a |', '| typed |'))
  })

  it('is dropped with Escape', async () => {
    const { table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    type('typed')
    press(field()!, 'Escape')
    leaveFields()
    expect(text()).toBe(plain)
    expect(field()).toBeNull()
  })
})

describe('clearing a selected cell', () => {
  it('changes only that cell', async () => {
    const { view, table, text } = await openTable('A | B\n:--|--:\nfoo |  bar\n x | y')
    click(table().rows[1].cells[1])
    press(field()!, 'Escape')
    press(table().rows[1].cells[1], 'Delete')
    expect(text()).toBe('A | B\n:--|--:\n| foo |  |\n x | y')
    undo(view)
    expect(text()).toBe('A | B\n:--|--:\nfoo |  bar\n x | y')
  })

  it('gives its text to the clipboard when it is cut', async () => {
    const { table, text } = await openTable(plain)
    const cell = table().rows[1].cells[0]
    click(cell)
    press(field()!, 'Escape')
    const setData = vi.fn()
    const cut = Object.assign(new Event('cut', { bubbles: true, cancelable: true }), {
      clipboardData: { setData },
    })
    document.activeElement!.dispatchEvent(cut)
    expect(setData).toHaveBeenCalledWith('text/plain', 'a')
    expect(text()).toBe(plain.replace('| a |', '|  |'))
  })

  it('does nothing in an empty cell', async () => {
    const source = '| A | B |\n| --- | --- |\n|  | x |'
    const { table, text } = await openTable(source)
    click(table().rows[1].cells[0])
    press(field()!, 'Escape')
    press(table().rows[1].cells[0], 'Backspace')
    expect(text()).toBe(source)
  })
})

describe('dragging the edge of a column', () => {
  function drag(target: Element, distance: number, end = 'pointerup') {
    const send = (type: string, clientX: number) =>
      target.dispatchEvent(new PointerEvent(type, { pointerId: 1, isPrimary: true, clientX, bubbles: true }))
    send('pointerdown', 0)
    send('pointermove', distance)
    send(end, distance)
  }
  // Every column is a bit less than 400px wide.
  function setWidth() {
    const box = vi.spyOn(HTMLTableCellElement.prototype, 'getBoundingClientRect')
    box.mockReturnValue(new DOMRect(0, 0, 399.02, 40))
    onTestFinished(() => box.mockRestore())
  }
  async function openWide() {
    setWidth()
    const { view, table } = await openTable(plain)
    const sizes = sizesFor.get(view)!
    const size = { width: 0, height: 0, fullWidth: true, columns: [100, 100] }
    sizes.set(0, plain.indexOf('\n\n'), 'table', size)
    sizes.refresh()
    const [first, second] = table().rows[0].cells
    return {
      view,
      sizes,
      table: table(),
      first,
      second,
      handle: first.querySelector('.fr-column-resize')!,
      shows: () => [first.style.width, second.style.width],
    }
  }

  it('keeps a table at full width', async () => {
    const { sizes, table, first, second, handle } = await openWide()
    drag(handle, 200)
    expect(sizes.get(0, 'table')).toMatchObject({ fullWidth: true, columns: [600, 400] })
    expect(table.style.width).toBe('var(--ed-full)')
    expect([first.style.width, second.style.width]).toEqual(['60%', '40%'])
  })

  it('puts the columns back when it is interrupted', async () => {
    const { sizes, first, second, handle } = await openWide()
    drag(handle, 200, 'pointercancel')
    expect(sizes.get(0, 'table')!.columns).toEqual([100, 100])
    expect([first.style.width, second.style.width]).toEqual(['50%', '50%'])
  })

  it('is a step to undo, for which the note gets the focus', async () => {
    const { view, handle, shows } = await openWide()
    drag(handle, 0)
    expect(view.hasFocus).toBe(false)
    drag(handle, 200)
    expect(view.hasFocus).toBe(true)
    undo(view)
    expect(shows()).toEqual(['50%', '50%'])
    redo(view)
    expect(shows()).toEqual(['60%', '40%'])
  })

  it('can be undone from a cell, which stays selected', async () => {
    const { table, handle, shows } = await openWide()
    const cell = table.rows[1].cells[0]
    click(cell)
    press(field()!, 'Escape')
    drag(handle, 200)
    expect(document.activeElement).toBe(cell)
    press(cell, 'z', { ctrlKey: true })
    expect(shows()).toEqual(['50%', '50%'])
    expect(document.activeElement).toBe(cell)
  })

  it('makes an open cell lower once its text fits', async () => {
    const { table, handle } = await openWide()
    const cell = table.rows[1].cells[0]
    click(cell)
    const height = vi.spyOn(field()!, 'scrollHeight', 'get').mockReturnValue(66)
    type('two lines')
    expect(cell.style.height).toContain('66px')
    height.mockReturnValue(0)
    drag(handle, 200)
    expect(cell.style.height).toBe('')
    expect(value()).toBe('two lines')
  })

  it('can be undone when a double click made the column fit its text', async () => {
    setWidth()
    const { view, table } = await openTable(plain)
    const widths = () => Array.from(table().rows[0].cells, (cell) => cell.style.width)
    const handle = table().rows[0].cells[0].querySelector('.fr-column-resize')!
    handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    // Text would wrap in a column that is narrower by a part of a pixel.
    expect(widths()).toEqual(['400px', '400px'])
    expect(view.hasFocus).toBe(true)
    undo(view)
    expect(widths()).toEqual(['', ''])
  })
})

describe('the size of a table', () => {
  async function openSized(source: string) {
    const opened = await openTable(source)
    const sizes = sizesFor.get(opened.view)!
    const size = { width: 0, height: 300, fullWidth: true, columns: [100, 300] }
    sizes.set(0, source.indexOf('\n\n'), 'table', size)
    sizes.refresh()
    return { ...opened, sizes, size }
  }

  it('stays the same when a row is added', async () => {
    const { table, text, sizes, size } = await openSized(plain)
    click(table().rows[2].cells[1])
    press(field()!, 'Tab')
    await settled()
    expect(text()).toContain('|  |  |')
    expect(sizes.get(0, 'table')).toMatchObject(size)
    expect(table().style.width).toBe('var(--ed-full)')
  })

  it('stays the same when its first cell changes', async () => {
    const source = plain.replaceAll(/^\| | \|$/gm, '')
    const { table, text, sizes, size } = await openSized(source)
    click(table().rows[0].cells[0])
    type('**Name**')
    press(field()!, 'Enter')
    await settled()
    expect(text()).toContain('**Name** | ')
    expect(sizes.get(0, 'table')).toMatchObject(size)
  })
})

describe('the options of a column', () => {
  async function choose(table: HTMLTableElement, cell: Element, action: string) {
    click(cell)
    press(field()!, 'Escape')
    press(cell, ' ', { ctrlKey: true })
    await settled()
    expect(table.dataset.selection).toBe('column')
    const item = [...document.querySelectorAll('[role^=menuitem]')].find((one) => one.textContent === action)
    click(item!)
    await settled()
  }

  it('move it together with its width', async () => {
    const { view, table, text } = await openTable(plain)
    const sizes = sizesFor.get(view)!
    sizes.set(0, plain.indexOf('\n\n'), 'table', { width: 0, height: 0, columns: [100, 300] })
    sizes.refresh()
    await choose(table(), table().rows[1].cells[0], 'Move column right')
    expect(text()).toBe('| N | Name |\n| --- | --- |\n| 1 | a |\n| 2 | b |\n\nafter')
    expect(sizes.get(0, 'table')!.columns).toEqual([300, 100])
    expect([...table().rows[0].cells].map((cell) => cell.style.width)).toEqual(['300px', '100px'])
    expect(document.activeElement).toBe(table().rows[1].cells[1])
  })

  it('move the width of an empty column too', async () => {
    const { view, table } = await openTable('|  |  |\n| --- | --- |\n|  |  |')
    const sizes = sizesFor.get(view)!
    sizes.set(0, view.state.doc.length, 'table', { width: 0, height: 0, columns: [100, 300] })
    sizes.refresh()
    await choose(table(), table().rows[1].cells[0], 'Move column right')
    expect(sizes.get(0, 'table')!.columns).toEqual([300, 100])
    expect(document.activeElement).toBe(table().rows[1].cells[1])
    undo(view)
    expect(sizes.get(0, 'table')!.columns).toEqual([100, 300])
  })

  it.each([
    ['Move column right', ['300px', '100px']],
    ['Insert column right', ['100px', '100px', '300px']],
    ['Delete column', ['300px']],
  ])('%s, and undo brings the widths back with the text', async (action, after) => {
    const { view, table, text } = await openTable(plain)
    const size = { width: 0, height: 0, columns: [100, 300] }
    commitLayout(view, [{ from: 0, to: plain.indexOf('\n\n'), kind: 'table', size }])
    const widths = () => Array.from(table().rows[0].cells, (cell) => cell.style.width)
    await choose(table(), table().rows[1].cells[0], action)
    expect(widths()).toEqual(after)
    const changed = text()
    undo(view)
    await settled()
    expect(text()).toBe(plain)
    expect(widths()).toEqual(['100px', '300px'])
    redo(view)
    await settled()
    expect(text()).toBe(changed)
    expect(widths()).toEqual(after)
    undo(view)
    undo(view)
    await settled()
    expect(widths()).toEqual(['', ''])
  })
})

describe('the keyboard', () => {
  it('goes from cell to cell and back to the text', async () => {
    const { view, table } = await openTable('Intro\n\n' + plain)
    const at = () => {
      const cell = document.activeElement!.closest('td, th') as HTMLTableCellElement
      return [(cell.parentElement as HTMLTableRowElement).rowIndex, cell.cellIndex]
    }
    click(table().rows[1].cells[0])
    press(field()!, 'Escape')
    const go = (key: string, init = {}) => {
      press(document.activeElement!, key, init)
      return at()
    }
    expect(go('ArrowRight')).toEqual([1, 1])
    expect(go('Tab')).toEqual([2, 0])
    expect(go('Tab', { shiftKey: true })).toEqual([1, 1])
    expect(go('ArrowUp')).toEqual([0, 1])
    expect(go('ArrowLeft')).toEqual([0, 0])
    press(document.activeElement!, 'ArrowUp')
    expect(view.state.selection.main.head).toBe('Intro\n'.length)
    expect(view.hasFocus).toBe(true)
  })

  it('begins a cell with a character that needs AltGr', async () => {
    const { table } = await openTable(plain)
    click(table().rows[1].cells[0])
    press(field()!, 'Escape')
    press(document.activeElement!, 'q', { ctrlKey: true, altKey: true })
    expect(field()).toBeNull()
    press(document.activeElement!, '@', { ctrlKey: true, altKey: true, modifierAltGraph: true })
    expect(value()).toBe('@')
  })

  it('undoes a change of the note from a cell, which stays selected', async () => {
    const { table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    type('**typed**')
    press(field()!, 'Enter')
    await settled()
    press(document.activeElement!, 'z', { ctrlKey: true })
    await settled()
    expect(text()).toBe(plain)
    expect(document.activeElement).toBe(table().rows[2].cells[0])
    press(document.activeElement!, 'y', { ctrlKey: true })
    expect(text()).toBe(plain.replace('| a |', '| **typed** |'))
  })
})

describe('the Markdown of an open cell', () => {
  const formatted = '**bold** [Docs](https://x.com) [[Tools\\|My tools]] `code` a<br>b'
  const source = `| A |\n| --- |\n| ${formatted} |`
  // Without the address that a link shows when the caret is in it.
  const shown = () => field()!.textContent

  it('stays hidden, as in the text of the note', async () => {
    const { table, text } = await openTable(source)
    click(table().rows[1].cells[0])
    expect(value()).toBe(formatted.replace('\\|', '|'))
    expect(shown()).toBe('bold Docs My tools code ab')
    expect(field()!.querySelectorAll('br')).toHaveLength(1)
    press(field()!, 'Enter')
    expect(text()).toBe(source)
  })

  it('keeps the same emphasis when focused and unfocused', async () => {
    const cellText = 'uh**-**oh; UK *bu**tt**on* /bʌʔn̩/'
    const { table } = await openTable(`| IPA | Examples |\n| --- | --- |\n| **ʔ** | ${cellText} |`)
    const cell = table().rows[1].cells[1]
    const strong = [...cell.querySelectorAll('strong')].map((el) => el.textContent)
    const em = [...cell.querySelectorAll('em')].map((el) => el.textContent)
    click(cell)
    const openStrong = [...field()!.querySelectorAll('.folio-StrongEmphasis')].map((el) => el.textContent)
    const openEm = [...field()!.querySelectorAll('.folio-Emphasis')].map((el) => el.textContent)
    expect(strong).toEqual(['oh; UK *bu'])
    expect(em).toEqual([])
    expect(openStrong).toEqual(strong)
    expect(openEm).toEqual(em)
  })

  it('shows around the caret if the owner wants that', async () => {
    const { table } = await openTable(source, { revealMarkup: true })
    click(table().rows[1].cells[0])
    // The editor learns of its focus a moment later.
    editor().dispatch({ selection: { anchor: 3 } })
    await vi.waitUntil(() => shown().includes('**bold**'))
    expect(shown()).not.toContain('`code`')
  })

  it('becomes formatting when it is typed, and undo brings it back', async () => {
    const { table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    write(' **x**')
    expect(shown()).toBe('a x')
    press(field()!, 'z', { ctrlKey: true })
    expect(shown()).toBe('a **x**')
    press(field()!, 'y', { ctrlKey: true })
    press(field()!, 'Enter')
    expect(text()).toBe(plain.replace('| a |', '| a **x** |'))
  })

  it('shows a picture with the text below it', async () => {
    const { table, text } = await openTable(plain.replace('| a |', '| ![P](p.png) below |'))
    click(table().rows[1].cells[0])
    expect(value()).toBe('![P](p.png) below')
    expect(field()!.querySelectorAll('.folio-cell-part')).toHaveLength(1)
    // The space between them isn't seen in the cell either.
    expect(field()!.querySelector('.cm-line')!.lastChild!.textContent).toBe('below')
    write('!')
    press(field()!, 'Enter')
    expect(text()).toContain('| ![P](p.png) below! |')
  })

  it('has no blocks', async () => {
    const list = '| A |\n| --- |\n| - 5 |\n| # 1 |\n| > a |'
    const { table, text } = await openTable(list)
    for (const [i, words] of ['- 5', '# 1', '> a'].entries()) {
      click(table().rows[i + 1].cells[0])
      expect(shown()).toBe(words)
      press(field()!, 'Escape')
    }
    click(table().rows[1].cells[0])
    editor().dispatch({ changes: { from: 0, to: 3 } })
    write('# b')
    expect(value()).toBe('# b')
    press(field()!, 'Enter')
    expect(text()).toBe(list.replace('- 5', '# b'))
  })

  it('stays in one line when several are put in', async () => {
    const { table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    press(field()!, 'Escape')
    const paste = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
      clipboardData: { types: ['text/plain'], getData: () => 'one\ntwo' },
    })
    document.activeElement!.dispatchEvent(paste)
    expect(value()).toBe('one<br>two')
    press(field()!, 'Enter')
    expect(text()).toBe(plain.replace('| a |', '| one<br>two |'))
  })
  describe('of copied cells', () => {
    const paste = (target: Element, text: string) => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      const clipboardData = {
        types: ['text/plain'],
        files: [],
        getData: (type: string) => (type === 'text/plain' ? text : ''),
      }
      target.dispatchEvent(Object.assign(event, { clipboardData }))
    }
    const filled = '| Name | N |  |\n| --- | --- | --- |\n| a | 1 |  |\n| b | x | y |\n|  | z | 3 |\n\nafter'

    it('fills the table from the selected cell on, as one step', async () => {
      const { table, text, view } = await openTable(plain)
      click(table().rows[2].cells[1])
      press(field()!, 'Escape')
      paste(document.activeElement!, 'x\ty\r\nz\t3\r\n')
      await settled()
      expect(text()).toBe(filled)
      expect(field()).toBeNull()
      expect(document.activeElement).toBe(table().rows[2].cells[1])
      undo(view)
      expect(text()).toBe(plain)
    })
    it('fills it from an open cell on, and undo brings back what was typed there', async () => {
      const { table, text, view } = await openTable(plain)
      click(table().rows[2].cells[1])
      type('typed')
      paste(field()!, 'x\ty\nz\t3')
      await settled()
      expect(text()).toBe(filled)
      undo(view)
      expect(text()).toBe(plain.replace('| 2 |', '| typed |'))
    })
    it('shows what was typed when the cells are the same as in the table by then', async () => {
      const { table, text } = await openTable(plain)
      click(table().rows[1].cells[0])
      type('typed')
      paste(field()!, 'typed\t1')
      await settled()
      expect(text()).toBe(plain.replace('| a |', '| typed |'))
      expect(table().rows[1].cells[0].textContent).toBe('typed')
    })
  })
  it('gets no empty line from what a spreadsheet copies', async () => {
    const { table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    press(field()!, 'Escape')
    const paste = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
      clipboardData: { types: ['text/plain'], getData: () => 'one\r\n' },
    })
    document.activeElement!.dispatchEvent(paste)
    press(field()!, 'Enter')
    expect(text()).toBe(plain.replace('| a |', '| one |'))
  })
})

describe('words of an open cell that get a format', () => {
  const words = (view: EditorView) => selectedCells(view)?.range.quote
  const format = (kind: Format) => editor().dispatch(formatSelection(editor().state, kind))
  async function select(text: string) {
    const note = await openTable(`| Name | N |\r\n| --- | --- |\r\n| ${text} | 1 |\r\n\r\nafter`)
    const cell = note.table().rows[1].cells[0]
    click(cell)
    editor().dispatch({ selection: { anchor: 0 } })
    write('new ')
    const at = value()!.indexOf('words')
    editor().dispatch({ selection: { anchor: at, head: at + 5 } })
    return { ...note, cell }
  }

  it('stay selected in the note for the next one, and the cell stays open', async () => {
    const { view, text, cell } = await select('a \\| words')
    const shown = field()
    format('bold')
    expect(words(view)).toBe('words')
    format('italic')
    expect(words(view)).toBe('words')
    expect(field()).toBe(shown)
    expect(document.activeElement).toBe(shown)
    expect(text()).toContain('| new a \\| ***words*** | 1 |\r\n')
    // The table is still the same one, and shows them once the cell closes.
    press(field()!, 'Escape')
    await settled()
    expect(cell.isConnected).toBe(true)
    expect(cell.querySelector('em strong, strong em')!.textContent).toBe('words')
    expect(cell.querySelectorAll('.fr-row-options')).toHaveLength(1)
  })

  it('are steps of their own to undo, without what was typed before', async () => {
    const { view, text } = await select('words')
    format('bold')
    press(field()!, 'Escape')
    undo(view)
    expect(text()).toContain('| new words | 1 |')
    undo(view)
    expect(text()).toContain('| words | 1 |')
  })
})

describe('what a cell offers while it is written', () => {
  const entries = [
    { id: 'plans', path: 'Plans.md', kind: 'note', size: 1, hash: 'plans', revision: 1 },
    { id: 'pipe', path: 'A | B.md', kind: 'note', size: 1, hash: 'pipe', revision: 1 },
  ] as unknown as Entry[]
  const text = '# First\n\n#home\n\n| Name | N |\n| --- | --- |\n|  | 1 |\n| b | 2 |'
  const shown = () => currentCompletions(editor().state).map(({ label }) => label)
  async function offers(keys: string) {
    const doc = { id: 'note', path: 'Note.md', kind: 'note', text, revision: 1, threads: [] }
    const note = await openTable(text, { entries, doc })
    click(note.table().rows[1].cells[0])
    write(keys)
    await vi.waitFor(() => expect(completionStatus(editor().state)).toBe('active'))
    // It takes no key before somebody can have seen it.
    await new Promise((resolve) => setTimeout(resolve, 80))
    return note
  }

  it('are the notes to link to, and Enter and Tab take one without leaving the cell', async () => {
    const wiki = await offers('[[Pl')
    expect(shown()).toEqual(['Plans'])
    press(field()!, 'Enter')
    expect(value()).toBe('[[Plans]]')
    wiki.view.destroy()

    const link = await offers('see @A')
    press(field()!, 'Tab')
    expect(value()).toBe('see [A \\| B](A%20%7C%20B.md)')
    press(field()!, 'Enter')
    expect(link.text()).toContain('\n| see [A \\| B](A%20%7C%20B.md) | 1 |\n')
  })

  it('closes with Escape before the cell does', async () => {
    await offers('[[Pl')
    press(field()!, 'Escape')
    expect(completionStatus(editor().state)).toBeNull()
    expect(value()).toBe('[[Pl')
  })

  it('is a list of the note, which the table does not cut off', async () => {
    const { view, table, text } = await offers('[[Pl')
    const list = document.querySelector('.cm-tooltip-autocomplete')!
    expect(table().contains(list)).toBe(false)
    expect(list.closest('.cm-editor')).toBe(view.dom)
    // A press on an entry takes it, and the cell stays open.
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    list.querySelector('li')!.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
    expect(value()).toBe('[[Plans]]')
    expect(document.activeElement).toBe(field())
    // Scrolling the list doesn't leave the cell, but going on from there to the note does.
    write(' [[Pl')
    await vi.waitFor(() => expect(completionStatus(editor().state)).toBe('active'))
    const entries = document.querySelector<HTMLElement>('.cm-tooltip-autocomplete > ul')!
    entries.tabIndex = -1
    entries.focus()
    await settled()
    expect(field()).not.toBeNull()
    view.focus()
    await settled()
    expect(field()).toBeNull()
    expect(view.dom.querySelector('.cm-tooltip')).toBeNull()
    expect(text()).toContain('| [[Plans]] [[Pl | 1 |')
  })

  it('has the headings and tags of the whole note', async () => {
    const note = await offers('[[#')
    expect(shown()).toEqual(['First'])
    note.view.destroy()
    await offers('#ho')
    expect(shown()).toContain('home')
  })

  it('links the words that an address is pasted over', async () => {
    const { table } = await openTable(plain)
    click(table().rows[1].cells[0])
    const paste = (data: string) => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      field()!.dispatchEvent(Object.assign(event, { clipboardData: { getData: () => data } }))
    }
    editor().dispatch({ selection: { anchor: 0, head: 1 } })
    paste('https://example.com/a')
    expect(value()).toBe('[a](https://example.com/a)')
    paste('https://example.com/b')
    expect(value()).toBe('[a](https://example.com/b)')
    // Two lines are no address.
    paste('https://example.com/c\nwords')
    expect(value()).toBe('[https://example.com/c<br>words](https://example.com/b)')
  })
})

it('undoes what was typed in a cell before it goes on with the note', async () => {
  const { table, text } = await openTable(plain)
  click(table().rows[1].cells[0])
  type('first')
  press(field()!, 'Enter')
  await settled()
  click(table().rows[1].cells[0])
  write('x')
  press(field()!, 'z', { ctrlKey: true })
  expect(value()).toBe('first')
  expect(text()).toContain('| first |')
  press(field()!, 'z', { ctrlKey: true })
  expect(text()).toBe(plain)
})

it('undoes overwriting a selected cell by typing back to its original value', async () => {
  const { table } = await openTable(plain)
  click(table().rows[1].cells[0])
  press(field()!, 'Escape')
  press(document.activeElement!, 'x')
  expect(value()).toBe('x')
  press(field()!, 'z', { ctrlKey: true })
  expect(value()).toBe('a')
})
