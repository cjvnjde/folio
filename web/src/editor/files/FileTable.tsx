import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { flushSync } from 'react-dom'
import { undo } from '@codemirror/commands'
import { ChevronDown, Plus } from 'lucide-react'
import {
  DataGrid,
  type CellKeyDownArgs,
  type CellKeyboardEvent,
  type Column,
  type ColumnWidths,
  type DataGridHandle,
  type RenderEditCellContentProps,
} from 'react-data-grid'
import 'react-data-grid/lib/styles.css'
import {
  addColumn,
  addRow,
  fillCells,
  follow,
  moveColumnRight,
  moveRowDown,
  removeColumn,
  removeRow,
  setCell,
  type Row,
  type Table,
} from './csv'
import { keyOfCell, type Cell, type MarkedCell } from './cellParts'
import type { TableFile } from './tableFile'
import { onLeave } from '../../lib/leaving'
import { forInputMethod } from '../../ui/inputMethod'
import { partKey } from '../../markdown/passages'
import { usePartMarks } from '../parts/partMarks'
import '../parts/partMarks.css'
import { historyCommand } from '../tables/tableGrid'
import { tableMenu } from '../tables/tableMenu'
import { pastedCells } from '../typing/pastedCells'
import { caretPointFromCoords } from '../parts/caretPoint'
import type { Axis } from '../tables/tableModel'
import './fileTable.css'

// The first column has the numbers of the rows.
const numbers = 'numbers'
// Above this many cells, only those in view are on the page.
const mostCells = 4000
const rowHeight = 36

const nameOf = (names: string[], column: number) => names[column] || `Column ${column + 1}`

/** Where a click opens a cell: the place in its text. */
function clickedText(event: { target: EventTarget; clientX: number; clientY: number }) {
  const point = caretPointFromCoords(event.clientX, event.clientY)
  const inside = point?.node instanceof Text && (event.target as Element).contains(point.node)
  return inside ? point.offset : undefined
}

function Field({
  file,
  label,
  value,
  caret,
  above = 0,
  below,
  change,
  close,
  openAgain,
  ...keys
}: {
  file: TableFile
  label: string
  value: string
  /** Where the caret goes. Without it, all text is selected. */
  caret?: number
  /** How many rows there are for it to grow over, with its own. */
  above?: number
  below: number
  change: (value: string) => void
  /** Saves what is typed and closes the field. */
  close: () => void
  /** Opens it again after the table changed, wherever it is then. */
  openAgain: (before: Table, caret?: number) => void
} & Pick<React.ComponentProps<'textarea'>, 'onKeyDown' | 'onBlur'>) {
  const field = useRef<HTMLTextAreaElement>(null)
  const [start] = useState(caret)
  useEffect(() => {
    const { current } = field
    current!.focus({ preventScroll: true })
    if (start === undefined) current!.select()
    else current!.setSelectionRange(start, start)
  }, [start])
  // Below the last row, it would make the table scroll.
  const up = below < 3 && above > below
  const leave = useEffectEvent(() => {
    const { selectionStart, selectionEnd, value } = field.current!
    const typing = document.activeElement === field.current
    const all = selectionStart === 0 && selectionEnd === value.length
    close()
    const before = file.table
    return () => {
      if (typing) openAgain(before, all ? undefined : selectionEnd)
    }
  })
  useEffect(() => {
    file.hold(() => leave())
    return () => file.hold()
  }, [file])
  return (
    <textarea
      ref={field}
      className="file-table-field"
      rows={1}
      aria-label={label}
      value={value}
      style={{ [up ? 'bottom' : 'top']: 0, maxHeight: `min(12em, ${Math.max(above, below) * rowHeight}px)` }}
      onChange={(event) => change(event.target.value)}
      {...keys}
    />
  )
}

/** A cell to go to. */
export interface ShownCell extends Cell {
  /** The focus stays where it is. */
  quiet?: boolean
  /**
   * It is the one that was chosen before the table got other rows, and has only another place now.
   * So nothing scrolls, and it has the focus if it had it before.
   */
  stays?: boolean
}

const none: MarkedCell[] = []
/** Marks a cell that the chat points at, with its number. */
function CellPart({ marked, row, column }: Cell & { marked: MarkedCell[] }) {
  const { onPage: lit } = usePartMarks()
  const part = marked.findLast((cell) => cell.row === row && cell.column === column)?.part
  if (!part) return null
  const key = partKey(part)
  const names = ['part-box is-words is-cell', part.sent && 'is-sent', lit === key && 'is-lit']
  return (
    <span className={names.filter(Boolean).join(' ')} data-part={key}>
      <span className="part-number">{part.id}</span>
    </span>
  )
}

/** A table in a file, such as CSV. Its first row has the names of the columns. */
export function FileTable({
  file,
  name,
  onCell,
  marked = none,
  shown,
  numbers: numbered,
  found,
}: {
  file: TableFile
  name: string
  /** Gets the row and column from 1 of the cell that has the focus. The names are in row 0. */
  onCell?: (row: number, column: number) => void
  /** The cells that the chat points at. */
  marked?: MarkedCell[]
  shown?: ShownCell
  /** The numbers of the rows, if they are not counted from the one below the names. */
  numbers?: number[]
  /** The cells that have words someone looks for, each by `keyOfCell`. */
  found?: Set<string>
}) {
  const table = useSyncExternalStore(file.subscribe, file.current)
  const { editable } = file
  const { width } = table
  const names = table.rows[0].cells
  const rows = useMemo(() => table.rows.slice(1), [table])
  const count = rows.length
  const grid = useRef<DataGridHandle>(null)
  const caret = useRef<number>(undefined)
  const [widths, setWidths] = useState<ColumnWidths>(new Map())
  const partly = table.rows.length * width > mostCells
  // A column grows with what is in it, unless someone chose its width. In a large table, that
  // would depend on the rows in view.
  useLayoutEffect(() => {
    if (!partly) setWidths((widths) => new Map([...widths].filter(([, { type }]) => type === 'resized')))
  }, [table, partly])
  // The column whose name is being typed.
  const [naming, setNaming] = useState<{ column: number; value: string; caret?: number }>()

  /** Goes to a cell, or to one near it if the table has become smaller. The names are in row -1. */
  const focus = useCallback(
    (rowIdx: number, idx: number, quiet = false) => {
      const { rows, width } = file.table
      const place = { rowIdx: Math.min(Math.max(rowIdx, -1), rows.length - 2), idx: Math.min(idx, width) }
      grid.current?.setActivePosition(place, { shouldFocus: !quiet })
      if (quiet) grid.current?.scrollToCell(place)
    },
    [file],
  )

  useEffect(() => {
    const left = new AbortController()
    onLeave(() => void file.finish(), left.signal)
    return () => left.abort()
  }, [file])

  useEffect(() => {
    if (shown && !shown.stays) focus(shown.row - 1, shown.column, shown.quiet)
  }, [shown, focus])
  // This stays true when new rows take away the cell that has the focus: nothing tells of that.
  const hasFocus = useRef(false)
  useLayoutEffect(() => {
    const { current } = grid
    if (!shown?.stays || !current) return
    const { activeElement: at } = document
    const shouldFocus = hasFocus.current && (at === document.body || !!current.element?.contains(at))
    current.setActivePosition({ rowIdx: shown.row - 1, idx: shown.column }, { shouldFocus })
  }, [shown])

  const closeMenu = useRef<() => void>(undefined)
  useEffect(() => () => closeMenu.current?.(), [])
  const openMenu = useCallback(
    (anchor: HTMLElement, axis: Axis, index: number) => {
      const isOpen = anchor.getAttribute('aria-expanded') === 'true'
      closeMenu.current?.()
      closeMenu.current = undefined
      if (isOpen) return
      const isRow = axis === 'row'
      const { rows, width } = file.table
      closeMenu.current = tableMenu(anchor, axis, index, isRow ? rows.length - 1 : width, (action) => {
        closeMenu.current?.()
        closeMenu.current = undefined
        const go = (index: number) => (isRow ? focus(index, 1) : focus(-1, index + 1))
        if (!action) {
          // A click elsewhere closes the menu too, and gets the focus.
          setTimeout(() => document.activeElement === document.body && go(index))
          return
        }
        // Other columns have the places of the widths now.
        if (!isRow)
          setWidths((widths) =>
            action === 'fit' ? new Map([...widths].filter(([key]) => key !== String(index))) : new Map(),
          )
        if (action === 'fit') return go(index)
        const { table } = file
        // The names come before the rows that are shown.
        const at = isRow ? index + 1 : index
        const [add, remove, moveOn] = isRow
          ? [addRow, removeRow, moveRowDown]
          : [addColumn, removeColumn, moveColumnRight]
        const { changes, target } = {
          before: () => ({ changes: add(table, at), target: index }),
          after: () => ({ changes: add(table, at + 1), target: index + 1 }),
          previous: () => ({ changes: moveOn(table, at - 1), target: index - 1 }),
          next: () => ({ changes: moveOn(table, at), target: index + 1 }),
          delete: () => ({ changes: remove(table, at), target: index }),
        }[action]()
        flushSync(() => file.change(changes))
        go(target)
      })
    },
    [file, focus],
  )

  const columns = useMemo(() => {
    const options = (axis: Axis, index: number, label: string, content: React.ReactNode) => (
      <button
        type="button"
        className="file-table-options"
        tabIndex={-1}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={false}
        // A press would take the focus from an open menu and close it before the click.
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.stopPropagation()
          openMenu(event.currentTarget, axis, index)
        }}
      >
        {content}
      </button>
    )
    const first: Column<Row> = {
      key: numbers,
      name: '',
      frozen: true,
      minWidth: 40,
      // The widest number is the last one, which a large table doesn't have on the page yet.
      width: 22 + 8 * String(numbered?.at(-1) ?? count).length,
      cellClass: 'file-table-number',
      headerCellClass: 'file-table-number',
      renderCell: ({ rowIdx }) =>
        editable
          ? options('row', rowIdx, `Options of row ${rowIdx + 1}`, rowIdx + 1)
          : (numbered?.[rowIdx + 1] ?? rowIdx + 1),
    }
    const others = Array.from({ length: width }, (_, index): Column<Row> => {
      const label = nameOf(names, index)
      const typed = naming?.column === index ? naming : undefined
      function rename(save: boolean) {
        if (save && typed) file.change(setCell(file.table, 0, index, typed.value))
        setNaming(undefined)
      }
      return {
        key: String(index),
        name: label,
        minWidth: 64,
        maxWidth: 420,
        width: 'max-content',
        resizable: true,
        editable,
        editorOptions: { closeOnExternalRowChange: false },
        cellClass: 'file-table-cell',
        headerCellClass: typed ? 'is-named' : undefined,
        renderCell: ({ row, rowIdx }) => (
          <>
            {row.cells[index]}
            {found?.has(keyOfCell(rowIdx + 1, index + 1)) && <span className="file-table-found" />}
            <CellPart marked={marked} row={rowIdx + 1} column={index + 1} />
          </>
        ),
        renderEditCell: ({ row, rowIdx, onRowChange, onClose }: RenderEditCellContentProps<Row>) => (
          <Field
            file={file}
            label={label}
            value={row.cells[index] ?? ''}
            caret={caret.current}
            // With the names.
            above={rowIdx + 2}
            below={count - rowIdx}
            change={(value) => {
              const cells = [...row.cells]
              while (cells.length <= index) cells.push('')
              onRowChange({ ...row, cells: cells.with(index, value) })
            }}
            close={() => onClose(true, false)}
            openAgain={(before, at) => {
              const lines = ({ rows }: Table) => rows.slice(1).map(({ cells }) => JSON.stringify(cells))
              const row = follow(lines(before), lines(file.table), rowIdx)
              const column = follow(before.rows[0].cells, file.table.rows[0].cells, index)
              if (row === undefined || column === undefined) return
              caret.current = at
              // The grid has to know the rows as they are now.
              flushSync(() => {})
              const place = { rowIdx: row, idx: column + 1 }
              flushSync(() => grid.current?.setActivePosition(place, { enableEditor: true }))
            }}
          />
        ),
        renderHeaderCell: () =>
          typed ? (
            <Field
              file={file}
              label="Column name"
              value={typed.value}
              caret={typed.caret}
              below={count + 1}
              change={(value) => setNaming({ ...typed, value })}
              close={() => flushSync(() => rename(true))}
              openAgain={(before, caret) => {
                const { cells } = file.table.rows[0]
                const column = follow(before.rows[0].cells, cells, index)
                if (column === undefined) return
                flushSync(() => setNaming({ column, value: cells[column] ?? '', caret }))
              }}
              onBlur={() => rename(true)}
              onKeyDown={(event) => {
                event.stopPropagation()
                if (forInputMethod(event) || !['Enter', 'Escape', 'Tab'].includes(event.key)) return
                event.preventDefault()
                rename(event.key !== 'Escape')
                const next = index + (event.shiftKey ? -1 : 1)
                if (event.key === 'Tab' && next >= 0 && next < width)
                  setNaming({ column: next, value: names[next] ?? '' })
                else focus(-1, index + 1)
              }}
            />
          ) : (
            <>
              <span
                className="file-table-name"
                onClick={
                  editable
                    ? (event) =>
                        setNaming({ column: index, value: names[index] ?? '', caret: clickedText(event) })
                    : undefined
                }
              >
                {names[index]}
              </span>
              {found?.has(keyOfCell(0, index + 1)) && <span className="file-table-found" />}
              <CellPart marked={marked} row={0} column={index + 1} />
              {editable && options('column', index, `Options of ${label}`, <ChevronDown size={14} />)}
            </>
          ),
      }
    })
    return [first, ...others]
  }, [count, editable, file, focus, found, marked, names, naming, numbered, openMenu, width])

  // Opens a cell, and adds a row for one after the last.
  function edit(rowIdx: number, idx: number) {
    if (idx < 1) [rowIdx, idx] = [rowIdx - 1, width]
    if (idx > width) [rowIdx, idx] = [rowIdx + 1, 1]
    if (rowIdx < 0) return
    caret.current = undefined
    // The grid has to know the new row, and what is typed next belongs to the new cell.
    if (rowIdx >= file.table.rows.length - 1) flushSync(() => file.change(addRow(file.table, rowIdx + 1)))
    flushSync(() => grid.current!.setActivePosition({ rowIdx, idx }, { enableEditor: true }))
  }

  // Opens the menu of the row or column that a cell is in.
  function menuAt(rowIdx: number, idx: number, axis: Axis) {
    const cell =
      axis === 'row' ? `[aria-rowindex="${rowIdx + 2}"]` : `[role="columnheader"][aria-colindex="${idx + 1}"]`
    const button = grid.current!.element!.querySelector<HTMLElement>(cell + ' .file-table-options')
    if (button) openMenu(button, axis, axis === 'row' ? rowIdx : idx - 1)
  }

  // The same keys as in the table of a note.
  function press(args: CellKeyDownArgs<Row>, event: CellKeyboardEvent) {
    const { rowIdx, column } = args
    const { key, shiftKey } = event
    const mod = event.metaKey || event.ctrlKey
    const take = () => {
      event.preventDefault()
      event.preventGridDefault()
    }
    if (!column || !editable) return
    if (args.mode === 'EDIT') {
      if (forInputMethod(event)) return event.preventGridDefault()
      // The app closes its panels with it otherwise.
      if (key === 'Escape') event.preventDefault()
      // A new line in the cell.
      else if (key === 'Enter' && event.altKey) event.preventGridDefault()
      else if (key === 'Enter') {
        take()
        args.onClose(true)
        focus(Math.max(rowIdx + (shiftKey ? -1 : 1), 0), column.idx)
      } else if (key === 'Tab') {
        take()
        args.onClose(true)
        edit(rowIdx, column.idx + (shiftKey ? -1 : 1))
      }
      return
    }
    caret.current = undefined
    if (key === ' ' && (shiftKey || mod)) {
      take()
      menuAt(rowIdx, column.idx, shiftKey ? 'row' : 'column')
    } else if (column.key === numbers) return
    else if (key === 'Backspace' || key === 'Delete') {
      take()
      file.change(setCell(file.table, rowIdx + 1, column.idx - 1, ''))
    } else if (key === 'Enter' || key === 'F2') {
      // The grid would open it too, and Enter then be part of the text.
      take()
      args.setActivePosition({ rowIdx, idx: column.idx }, { enableEditor: true })
    }
  }

  return (
    <div
      className={'file-table' + (editable ? ' is-editable' : '')}
      onFocus={() => (hasFocus.current = true)}
      onBlur={() => (hasFocus.current = false)}
      onKeyDown={(event) => {
        const target = event.target as Element
        const cell = target.closest('[role="gridcell"], [role="columnheader"]')
        // A letter has opened the cell by now, and the element that got it is gone.
        const row = cell?.closest('[role="row"]')
        if (!editable || !row || target.matches('textarea')) return
        const idx = Number(cell!.getAttribute('aria-colindex')) - 1
        const rowIdx = Number(row.getAttribute('aria-rowindex')) - 2
        const { key } = event
        const command = historyCommand(event.nativeEvent)
        if (command) {
          event.preventDefault()
          flushSync(() => (command === undo ? file.undo() : file.redo()))
          focus(rowIdx, idx)
          // The grid leaves the other keys of a name to us.
        } else if (rowIdx < 0 && idx > 0 && [' ', 'Enter', 'F2'].includes(key)) {
          event.preventDefault()
          if (key === ' ') menuAt(rowIdx, idx, 'column')
          else setNaming({ column: idx - 1, value: names[idx - 1] ?? '' })
        }
      }}
      // The grid and an open cell take only one.
      onPasteCapture={(event) => {
        const cell = (event.target as Element).closest('[role="gridcell"], [role="columnheader"]')
        const column = Number(cell?.getAttribute('aria-colindex')) - 2
        const copied = editable && column >= 0 && pastedCells(event.clipboardData, true)
        if (!copied) return
        event.preventDefault()
        event.stopPropagation()
        const index = Number(cell!.closest('[role="row"]')!.getAttribute('aria-rowindex')) - 1
        flushSync(() => {
          // Undo brings back what was typed there.
          file.leave()
          file.change(fillCells(file.table, index, column, copied))
        })
        flushSync(() => focus(index - 1, column + 1))
        // The grid does it only for a cell that was not the active one.
        grid.current!.element!.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()
      }}
      // The grid knows only copying and pasting.
      onCut={(event) => {
        const target = event.target as Element
        const row = target.matches('[role="gridcell"]') && target.closest('[role="row"]')
        const column = Number(target.getAttribute('aria-colindex')) - 2
        if (!editable || !row || column < 0 || window.getSelection()?.isCollapsed === false) return
        const index = Number(row.getAttribute('aria-rowindex')) - 1
        event.preventDefault()
        event.clipboardData.setData('text/plain', file.table.rows[index].cells[column] ?? '')
        file.change(setCell(file.table, index, column, ''))
      }}
    >
      <DataGrid
        ref={grid}
        aria-label={name}
        columns={columns}
        rows={rows}
        rowHeight={rowHeight}
        columnWidths={widths}
        onColumnWidthsChange={setWidths}
        enableVirtualization={partly}
        onRowsChange={(changed, { indexes, column }) => {
          const [row] = indexes
          const index = Number(column.key)
          file.change(setCell(file.table, row + 1, index, changed[row].cells[index] ?? ''))
        }}
        onCellClick={({ column, setActivePosition }, event) => {
          if (!editable || column.key === numbers) return
          caret.current = clickedText(event)
          setActivePosition({ enableEditor: true })
        }}
        onActivePositionChange={({ rowIdx, column }) =>
          onCell?.(rowIdx + 1, column && column.key !== numbers ? column.idx : 0)
        }
        onCellKeyDown={press}
        onCellCopy={({ row, column }, event) => {
          if (window.getSelection()?.isCollapsed === false) return
          event.preventDefault()
          event.clipboardData.setData('text/plain', row.cells[Number(column.key)] ?? '')
        }}
        onCellPaste={({ row, column }, event) => {
          const index = Number(column.key)
          if (column.key === numbers) return row
          event.preventDefault()
          const cells = [...row.cells]
          while (cells.length <= index) cells.push('')
          return { ...row, cells: cells.with(index, event.clipboardData.getData('text/plain').trimEnd()) }
        }}
        renderers={{
          noRowsFallback: editable && (
            <button type="button" className="file-table-add" onClick={() => edit(0, 1)}>
              <Plus size={16} /> Add row
            </button>
          ),
        }}
      />
    </div>
  )
}
