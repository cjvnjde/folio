// @vitest-environment jsdom
import '../testing/testDom'
import { createRef, forwardRef, useImperativeHandle, useState } from 'react'
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { render } from '../../ui/testing'
import type { Book } from './book'
import { SheetGrid, type Grid } from './SheetGrid'

const seen = { grid: [] as string[], cell: [] as string[], formula: [] as string[] }
let setEditing: (value: boolean) => void = () => {}
let showCompletions = false

vi.mock('@ironcalc/workbook', () => ({
  init: vi.fn(),
  IronCalc: forwardRef(function FakeIronCalc(_props, ref) {
    const [editing, set] = useState(false)
    setEditing = set
    useImperativeHandle(ref, () => ({
      setLanguage: () => {},
      workbook: { refresh: () => {} },
    }))
    return (
      <div
        className="ic-workbook-container"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget)
            seen.grid.push(
              `${event.altKey ? 'Alt+' : ''}${event.ctrlKey ? 'Ctrl+' : ''}${event.metaKey ? 'Meta+' : ''}${event.shiftKey ? 'Shift+' : ''}${event.key}`,
            )
        }}
      >
        <div className="ic-formula-bar">
          <div className="ic-editor-container">
            <textarea
              aria-label="formula bar"
              onKeyDown={(event) => {
                seen.formula.push(
                  `${event.altKey ? 'Alt+' : ''}${event.ctrlKey ? 'Ctrl+' : ''}${event.metaKey ? 'Meta+' : ''}${event.shiftKey ? 'Shift+' : ''}${event.key}`,
                )
              }}
            />
          </div>
        </div>
        <div className="ic-worksheet-sheet-container" onDoubleClick={(event) => event.stopPropagation()}>
          <div className="ic-worksheet-editor-wrapper">
            <div className={`ic-editor-container${editing ? '' : ' ic-editor-container--hidden'}`}>
              <textarea
                aria-label="cell editor"
                onKeyDown={(event) => {
                  seen.cell.push(
                    `${event.altKey ? 'Alt+' : ''}${event.ctrlKey ? 'Ctrl+' : ''}${event.metaKey ? 'Meta+' : ''}${event.shiftKey ? 'Shift+' : ''}${event.key}`,
                  )
                }}
              />
            </div>
          </div>
        </div>
        {showCompletions && <div className="ic-fh ic-fh-list" />}
      </div>
    )
  }),
}))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  seen.grid.length = 0
  seen.cell.length = 0
  seen.formula.length = 0
  showCompletions = false
})

function open(onEscape = vi.fn()) {
  const ref = createRef<Grid>()
  const book = { live: {} } as Book
  const view = render(
    <SheetGrid ref={ref} book={book} dark={false} name="Test.sheet" onReady={() => {}} onEscape={onEscape} />,
  )
  const grid = () => view.host.querySelector<HTMLElement>('.ic-workbook-container')!
  const sheet = () => view.host.querySelector<HTMLElement>('.ic-worksheet-sheet-container')!
  const cellField = () => view.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="cell editor"]')!
  const formulaField = () =>
    view.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="formula bar"]')!
  const press = (target: Element, init: KeyboardEventInit) =>
    act(() => {
      target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
    })
  const edit = (value: boolean) => act(() => setEditing(value))
  return { ref, grid, sheet, cellField, formulaField, press, edit, onEscape }
}

it('starts editing on Enter and clears the selection on Backspace', () => {
  const { grid, press } = open()
  press(grid(), { key: 'Enter' })
  press(grid(), { key: 'Enter', shiftKey: true })
  press(grid(), { key: 'Backspace' })
  expect(seen.grid).toEqual(['F2', 'F2', 'Delete'])
})

it('keeps arrow keys inside the cell when editing text or after double-clicking a formula', () => {
  const { grid, sheet, cellField, press, edit } = open()
  edit(true)
  // Direct typing of plain text still moves the caret with arrow keys instead of leaving the cell.
  press(grid(), { key: 'h' })
  cellField().value = 'hello'
  press(cellField(), { key: 'ArrowLeft' })
  press(cellField(), { key: 'ArrowRight', shiftKey: true })
  press(cellField(), { key: 'ArrowUp' })
  press(cellField(), { key: 'ArrowDown' })
  expect(seen.cell).toEqual([])

  // Double-clicking a formula enters edit mode so arrow keys move inside the formula.
  act(() => {
    sheet().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  })
  cellField().value = '=SUM(A1:A5)'
  press(cellField(), { key: 'ArrowLeft' })
  press(cellField(), { key: 'ArrowRight' })
  expect(seen.cell).toEqual([])
})

it('lets arrow keys pick formula references when typing a formula, and toggles with F2', () => {
  const { grid, cellField, press, edit } = open()
  edit(true)
  press(grid(), { key: '=' })
  cellField().value = '=SUM('
  press(cellField(), { key: 'ArrowDown' })
  expect(seen.cell).toEqual(['ArrowDown'])

  // F2 switches to edit mode so arrows move the caret inside the formula.
  press(cellField(), { key: 'F2' })
  press(cellField(), { key: 'ArrowLeft' })
  expect(seen.cell).toEqual(['ArrowDown'])

  // F2 again switches back to reference picking.
  press(cellField(), { key: 'F2' })
  press(cellField(), { key: 'ArrowRight' })
  expect(seen.cell).toEqual(['ArrowDown', 'ArrowRight'])
})

it('lets Up and Down navigate formula completions when the suggestion list is open', () => {
  showCompletions = true
  const { cellField, press, edit } = open()
  edit(true)
  cellField().value = '=SU'
  press(cellField(), { key: 'ArrowDown' })
  press(cellField(), { key: 'ArrowUp' })
  expect(seen.cell).toEqual(['ArrowDown', 'ArrowUp'])
})

it('inserts a newline on Cmd+Enter or Ctrl+Enter while keeping Ctrl+Shift+Enter for array formulas', () => {
  const { cellField, press, edit } = open()
  edit(true)
  press(cellField(), { key: 'Enter', metaKey: true })
  press(cellField(), { key: 'Enter', ctrlKey: true })
  press(cellField(), { key: 'Enter', ctrlKey: true, shiftKey: true })
  expect(seen.cell).toEqual(['Alt+Enter', 'Alt+Enter', 'Ctrl+Shift+Enter'])
})

it('reports isEditing only when the cell editor is open, not just because the formula bar exists', () => {
  const { ref, edit } = open()
  expect(ref.current!.isEditing()).toBe(false)
  edit(true)
  expect(ref.current!.isEditing()).toBe(true)
})

it('keeps Escape inside the grid when editing and leaves the sheet when idle', () => {
  const onEscape = vi.fn()
  const { grid, cellField, press, edit } = open(onEscape)
  press(grid(), { key: 'Escape' })
  expect(onEscape).toHaveBeenCalledTimes(1)

  edit(true)
  press(cellField(), { key: 'Escape' })
  expect(onEscape).toHaveBeenCalledTimes(1)
  expect(seen.cell).toEqual(['Escape'])
})
