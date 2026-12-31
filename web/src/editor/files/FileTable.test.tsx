// @vitest-environment jsdom
import '../testing/testDom'
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { leaveFields } from '../../lib/leaving'
import { render } from '../../ui/testing'
import { FileTable } from './FileTable'
import { TableFile } from './tableFile'

beforeEach(() => void vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))

const source = 'Name,Price\nCoffee,3\nTea,2\n'

function open(text = source, editable = true) {
  let stored = text
  const save = async (change: (text: string) => string) => void (stored = change(stored))
  const file = new TableFile(text, { tabs: false, save: editable ? save : undefined })
  const { host } = render(<FileTable file={file} name="prices.csv" />)
  const cell = (row: number, column: number) =>
    host.querySelector<HTMLElement>(`[aria-rowindex="${row + 1}"] [aria-colindex="${column + 2}"]`)!
  const field = () => host.querySelector('textarea')
  return {
    file,
    host,
    cell,
    field,
    text: () => stored,
    click: (target: Element) => act(async () => (target as HTMLElement).click()),
    /** Presses keys where the focus is. */
    press: async (...keys: (string | KeyboardEventInit)[]) => {
      for (const key of keys) {
        const init = typeof key === 'string' ? { key } : key
        await act(async () => {
          const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
          document.activeElement!.dispatchEvent(event)
        })
      }
    },
    type: (value: string) =>
      act(async () => {
        const input = field()!
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value)
        input.dispatchEvent(new InputEvent('input', { bubbles: true }))
      }),
  }
}

/** Chooses from the menu that is open. */
const choose = (label: string) =>
  act(async () => {
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    items.find((item) => item.textContent === label)!.click()
  })

it('shows the first row as the names of the columns, and numbers the others', () => {
  const { host } = open()
  const texts = (selector: string) => [...host.querySelectorAll(selector)].map((cell) => cell.textContent)
  expect(texts('[role="columnheader"]')).toEqual(['', 'Name', 'Price'])
  expect(texts('[role="gridcell"]')).toEqual(['1', 'Coffee', '3', '2', 'Tea', '2'])
})

it('opens a cell with one click and saves it with Enter, which goes down', async () => {
  const { cell, click, field, press, text, type } = open()
  await click(cell(1, 1))
  expect(document.activeElement).toBe(field())
  await type('3,50')
  await press('Enter')
  expect(text()).toBe('Name,Price\nCoffee,"3,50"\nTea,2\n')
  expect(field()).toBeNull()
  expect(document.activeElement).toBe(cell(2, 1))
})

it('goes through the cells with Tab and adds a row after the last one', async () => {
  const { cell, click, field, press, text, type } = open()
  await click(cell(2, 0))
  await press('Tab')
  expect(field()!.value).toBe('2')
  await press('Tab')
  expect(field()!.value).toBe('')
  await type('Milk')
  await press({ key: 'Tab', shiftKey: true })
  expect(field()!.value).toBe('2')
  expect(text()).toBe(source + 'Milk,\n')
})

it('drops what was typed with Escape, which does nothing else', async () => {
  const { cell, click, press, text, type } = open()
  const others = vi.fn((event: Event) => event.defaultPrevented)
  window.addEventListener('keydown', others)
  await click(cell(1, 0))
  await type('Cocoa')
  await press('Escape')
  window.removeEventListener('keydown', others)
  expect(text()).toBe(source)
  expect(document.activeElement).toBe(cell(1, 0))
  expect(others).toHaveReturnedWith(true)
})

it('opens a selected cell with Enter without changing it', async () => {
  const { cell, click, field, press, text } = open()
  await click(cell(1, 0))
  await press('Escape', 'Enter')
  expect(field()!.value).toBe('Coffee')
  await press('Enter')
  expect(text()).toBe(source)
})

it('opens a selected cell with the first letter that is typed', async () => {
  const { cell, click, field, press } = open()
  const failed = vi.fn((event: Event) => event.preventDefault())
  window.addEventListener('error', failed)
  await click(cell(1, 0))
  await press('Escape', 'M')
  window.removeEventListener('error', failed)
  expect(document.activeElement).toBe(field())
  expect(failed).not.toHaveBeenCalled()
})

it('clears a cell, and undoes and repeats it', async () => {
  const { cell, click, press, text } = open()
  await click(cell(1, 0))
  await press('Escape', 'Backspace')
  expect(text()).toBe('Name,Price\n,3\nTea,2\n')
  await press({ key: 'z', ctrlKey: true })
  expect(text()).toBe(source)
  await press({ key: 'y', ctrlKey: true })
  expect(text()).toBe('Name,Price\n,3\nTea,2\n')
})

it('keeps the focus in the table when undo takes its row away', async () => {
  const { cell, click, press, text } = open()
  await click(cell(2, 1))
  await press('Tab', 'Escape', { key: 'z', ctrlKey: true })
  expect(text()).toBe(source)
  expect(document.activeElement).toBe(cell(2, 0))
})

it('changes the name of a column', async () => {
  const { cell, click, field, press, text, type } = open()
  await click(cell(0, 0).querySelector('.file-table-name')!)
  await type('Drink')
  await press('Tab')
  expect(field()!.value).toBe('Price')
  await type('Cost')
  await press('Escape')
  expect(text()).toBe('Drink,Price\nCoffee,3\nTea,2\n')
  expect(document.activeElement).toBe(cell(0, 1))
})

it('leaves the keys of an input method alone in the name of a column', async () => {
  const { cell, click, field, press, text } = open()
  await click(cell(0, 0).querySelector('.file-table-name')!)
  await press({ key: 'Enter', isComposing: true }, { key: 'Escape', isComposing: true })
  expect(document.activeElement).toBe(field())
  expect(text()).toBe(source)
})

it('keeps what is typed in its row while the assistant changes the table', async () => {
  const { cell, click, field, file, press, text, type } = open()
  const replace = (edit: (text: string) => string) => act(() => file.replace(edit))
  await click(cell(2, 1))
  await type('9')
  await replace((now) => now.replace('Tea', 'Milk,1\nTea'))
  expect(text()).toBe('Name,Price\nCoffee,3\nMilk,1\nTea,9\n')
  // The cell is still open, now one row further down.
  expect(cell(3, 1).contains(field())).toBe(true)
  expect(document.activeElement).toBe(field())
  await type('99')
  await replace((now) => now.replace(/^\w+/gm, '$&,x'))
  expect(cell(3, 2).contains(field())).toBe(true)
  await type('100')
  await press('Enter')
  expect(text()).toBe('Name,x,Price\nCoffee,x,3\nMilk,x,1\nTea,x,100\n')
  await press({ key: 'z', ctrlKey: true }, { key: 'z', ctrlKey: true })
  expect(text()).toBe('Name,Price\nCoffee,3\nMilk,1\nTea,99\n')
})

it('closes the open cell when the assistant deletes its row', async () => {
  const { cell, click, field, file, text, type } = open()
  await click(cell(1, 1))
  await type('9')
  await act(() => file.replace((now) => now.replace('Coffee,9\n', '')))
  expect(field()).toBeNull()
  expect(text()).toBe('Name,Price\nTea,2\n')
})

it('keeps the name of a column that is being typed in its place', async () => {
  const { cell, click, field, file, press, text, type } = open()
  await click(cell(0, 1).querySelector('.file-table-name')!)
  await type('Cost')
  await act(() => file.replace((now) => now.replace(/^\w+/gm, '$&,x')))
  expect(cell(0, 2).contains(field())).toBe(true)
  await type('Costs')
  await press('Enter')
  expect(text()).toBe('Name,x,Costs\nCoffee,x,3\nTea,x,2\n')
})

it.each([true, false])(
  'saves what is typed when the page is left (only out of sight: %s)',
  async (hidden) => {
    const { cell, click, field, text, type } = open()
    await click(cell(2, 1))
    await type('77')
    await act(async () => leaveFields(hidden))
    expect(text()).toBe('Name,Price\nCoffee,3\nTea,77\n')
    expect(field()!.value).toBe('77')
  },
)

it('has the menus of rows and columns', async () => {
  const { cell, click, host, press, text } = open()
  const button = (label: string) => host.querySelector(`[aria-label="${label}"]`)!
  await click(button('Options of row 2'))
  await choose('Move row up')
  expect(text()).toBe('Name,Price\nTea,2\nCoffee,3\n')
  expect(document.activeElement).toBe(cell(1, 0))
  await click(button('Options of Price'))
  await choose('Insert column left')
  expect(text()).toBe('Name,,Price\nTea,,2\nCoffee,,3\n')
  await press({ key: ' ', ctrlKey: true })
  await choose('Delete column')
  expect(text()).toBe('Name,Price\nTea,2\nCoffee,3\n')
})

it('copies or cuts a cell and pastes into another', async () => {
  const { cell, click, press, text } = open()
  const clipboard = { data: '', setData: (_: string, data: string) => void (clipboard.data = data) }
  const send = (type: string) =>
    act(async () => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      const clipboardData = { ...clipboard, getData: () => clipboard.data }
      document.activeElement!.dispatchEvent(Object.assign(event, { clipboardData }))
    })
  await click(cell(1, 0))
  await press('Escape')
  await send('copy')
  expect(clipboard.data).toBe('Coffee')
  await press('ArrowDown')
  await send('paste')
  expect(text()).toBe('Name,Price\nCoffee,3\nCoffee,2\n')
  await press('ArrowRight')
  await send('cut')
  expect(clipboard.data).toBe('2')
  expect(text()).toBe('Name,Price\nCoffee,3\nCoffee,\n')
  expect(document.activeElement).toBe(cell(2, 1))
})

it('fills the cells from one on with copied ones, as one step', async () => {
  const { cell, click, field, file, host, press, text, type } = open()
  const paste = (data: string) =>
    act(async () => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      const clipboardData = { getData: (type: string) => (type === 'text/plain' ? data : '') }
      document.activeElement!.dispatchEvent(Object.assign(event, { clipboardData }))
    })
  await click(cell(2, 1))
  await type('typed')
  await paste('4\tnew\nMilk\t"1,5"')
  expect(field()).toBeNull()
  expect(text()).toBe('Name,Price,\nCoffee,3,\nTea,4,new\n,Milk,"1,5"\n')
  expect(document.activeElement).toBe(cell(2, 1))
  await act(async () => file.undo())
  expect(text()).toBe('Name,Price\nCoffee,3\nTea,typed\n')
  await click(host.querySelector('.file-table-name')!)
  await paste('Drink\tCost\nMate\t5\n')
  expect(text()).toBe('Drink,Cost\nMate,5\nTea,typed\n')
  await press('ArrowDown')
  await paste('one\ntwo')
  expect(text()).toBe('Drink,Cost\n"one\ntwo",5\nTea,typed\n')
})

it('starts a table that has only names', async () => {
  const { click, field, host, press, text, type } = open('Name,Price\n')
  await click(host.querySelector('.file-table-add')!)
  expect(field()).not.toBeNull()
  await type('Coffee')
  await press('Enter')
  expect(text()).toBe(source.slice(0, 11) + 'Coffee,\n')
})

it('only shows a table that can’t be changed', async () => {
  const { cell, click, field, host, press, text } = open(source, false)
  expect(host.querySelector('button')).toBeNull()
  await click(cell(1, 0))
  await press('Enter', 'Backspace')
  expect(field()).toBeNull()
  expect(text()).toBe(source)
})
