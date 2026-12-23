import { blankAt } from '../markdown/blank'
import { markdownOffset } from './cellText'
import { cellValue } from './tableModel'
import { cellPoint, preselected } from './tableSelection'
import type { Target } from './tableSession'

type Cell = HTMLTableCellElement

// Where a click in the text of a cell puts the caret in its Markdown.
function caretAt(cell: Cell, event: MouseEvent, markdown: string) {
  const point = document.caretPositionFromPoint?.(event.clientX, event.clientY)
  const place = point && cellPoint(point.offsetNode, point.offset)
  const inside = place && cell.contains(point.offsetNode)
  return cellValue([inside ? markdown.slice(0, markdownOffset(markdown, place, true)) : markdown], 0).length
}

// A click on a blank selects it, so that typing fills it in.
function blankIn(cell: Cell, event: MouseEvent, value: string) {
  const field = (event.target as Element).closest('.folio-field')
  if (!field) return
  const words = field.textContent
  let nth = [...cell.querySelectorAll('.folio-field')]
    .filter((one) => one.textContent === words)
    .indexOf(field)
  for (let at = value.indexOf('{{'); at >= 0; at = value.indexOf('{{', at + 1)) {
    const found = blankAt(value, at)
    if (found?.[1] === words && !nth--) return { caret: at, end: at + found[0].length }
  }
}

/** The text of a cell, and what a click in it selects there. */
export function clicked(cell: Cell, event: MouseEvent, row: string[]) {
  const edit = cellValue(row, cell.cellIndex)
  const place = blankIn(cell, event, edit) ?? { caret: caretAt(cell, event, row[cell.cellIndex] ?? '') }
  return { edit, ...place }
}

/**
 * Shows an input over a cell, so that a click never changes the column widths.
 * `target` follows what is typed, and `typed` gets the text each time.
 */
export function cellEditor(cell: Cell, target: Target, original: string, typed: (text: string) => void) {
  const input = document.createElement('textarea')
  input.className = 'fr-cell-editor'
  input.setAttribute('aria-label', `Edit row ${target.row + 1}, column ${target.col + 1}`)
  input.value = target.edit!

  // Lets the row grow with the lines of the text, including pasted Markdown.
  function fit() {
    cell.style.height = ''
    // A textarea rounds fractional line heights and includes raw Markdown.
    // Keep the rendered row untouched until an edit needs another line.
    if (input.value === original) return
    const available = input.clientHeight
    if (input.scrollHeight > available + 1)
      cell.style.height = `min(${input.scrollHeight + cell.offsetHeight - available}px, 50dvh)`
  }
  function select({ caret, end, selectText }: Target) {
    if (selectText || end) {
      if (end) input.setSelectionRange(caret!, end)
      else input.select()
      preselected.add(input)
      const release = () => preselected.delete(input)
      input.addEventListener('keydown', release, { once: true })
      input.addEventListener('pointerdown', release, { once: true })
    } else if (caret !== undefined) input.setSelectionRange(caret, caret)
  }

  if (input.value !== original) typed(input.value)
  input.oninput = () => {
    typed(input.value)
    target.edit = input.value
    target.caret = input.selectionStart
    target.end = undefined
    target.selectText = false
    fit()
  }
  cell.append(input)
  fit()
  input.focus({ preventScroll: true })
  select(target)
  return {
    input,
    /** Whether the text differs from the one in the note. */
    get changed() {
      return input.value !== original
    },
    close() {
      cell.style.height = ''
      input.remove()
    },
  }
}
export type CellEditor = ReturnType<typeof cellEditor>
