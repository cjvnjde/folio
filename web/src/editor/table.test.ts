// @vitest-environment jsdom
import { undo } from '@codemirror/commands'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { sizesFor } from './layout'
import { redraw } from './reveal'
import { openNote, settled } from './testNote'

async function openTable(text: string, props = {}) {
  const note = await openNote(text, props)
  return { ...note, table: () => note.view.contentDOM.querySelector('table')! }
}

function press(target: Element, key: string, init: KeyboardEventInit = {}) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
}
const click = (target: Element) =>
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
const field = () => document.querySelector<HTMLTextAreaElement>('.fr-cell-editor')
function type(text: string) {
  field()!.value = text
  field()!.dispatchEvent(new Event('input', { bubbles: true }))
}

const plain = '| Name | N |\n| --- | --- |\n| a | 1 |\n| b | 2 |\n\nafter'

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
    field()!.setSelectionRange(2, 2)
    field()!.dispatchEvent(new Event('input', { bubbles: true }))
    sync(plain.replace(before, after))
    await settled()
    expect(text()).toBe(plain.replace(before, after).replace('| a |', '| typed |'))
    // Typing goes on in the same cell.
    expect(field()?.value).toBe('typed')
    expect(field()?.selectionStart).toBe(2)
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
    expect(field()?.value).toBe('other')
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

  it.each(['pagehide', 'beforeunload', 'popstate'])('is saved before the app handles %s', async (event) => {
    const { table, text } = await openTable(plain)
    let saved = ''
    const listener = () => (saved = text())
    window.addEventListener(event, listener)
    click(table().rows[1].cells[0])
    type('typed')
    window.dispatchEvent(new Event(event))
    window.removeEventListener(event, listener)
    expect(saved).toBe(plain.replace('| a |', '| typed |'))
  })

  it('is saved when the app goes to the background, and the cell stays open', async () => {
    const { table, text } = await openTable(plain)
    click(table().rows[1].cells[0])
    type('typed')
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    hidden.mockRestore()
    expect(text()).toBe(plain.replace('| a |', '| typed |'))
    await settled()
    expect(field()?.value).toBe('typed')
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
    window.dispatchEvent(new Event('pagehide'))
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
  async function openWide() {
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(400)
    onTestFinished(() => width.mockRestore())
    const { view, table } = await openTable(plain)
    const sizes = sizesFor.get(view)!
    const size = { width: 0, height: 0, fullWidth: true, columns: [100, 100] }
    sizes.set(0, plain.indexOf('\n\n'), 'table', size)
    sizes.refresh()
    const [first, second] = table().rows[0].cells
    return { sizes, table: table(), first, second, handle: first.querySelector('.fr-column-resize')! }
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
})
