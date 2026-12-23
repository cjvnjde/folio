import type { Axis } from './tableModel'

/** The buttons at the edges of a table that open the options of a row and a column. */
export function tableGrips(table: HTMLTableElement, open: (cell: HTMLTableCellElement, axis: Axis) => void) {
  function grip(axis: Axis) {
    const button = document.createElement('button')
    button.type = 'button'
    button.tabIndex = -1
    button.className = `fr-table-grip fr-${axis}-options`
    button.title = axis === 'row' ? 'Row options' : 'Column options'
    button.setAttribute('aria-label', button.title)
    button.setAttribute('aria-haspopup', 'menu')
    button.setAttribute('aria-keyshortcuts', axis === 'row' ? 'Shift+Space' : 'Control+Space')
    button.setAttribute('aria-expanded', 'false')
    // A press would take the focus from an open menu and close it before the click.
    button.onmousedown = (event) => event.preventDefault()
    button.onclick = () => open(button.parentElement as HTMLTableCellElement, axis)
    return button
  }
  const row = grip('row'),
    column = grip('column')
  return {
    row,
    column,
    /** Moves the grips to the row and the column of a cell. */
    place(cell: HTMLTableCellElement) {
      const first = (cell.parentElement as HTMLTableRowElement).cells[0],
        top = table.rows[0].cells[cell.cellIndex]
      if (row.parentElement !== first) first.append(row)
      if (column.parentElement !== top) top.append(column)
    },
    remove() {
      row.remove()
      column.remove()
    },
  }
}
