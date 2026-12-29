import { Facet } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { EditorProps } from '../types'
import { touchMenu } from '../../ui/typing'
import { relabel } from '../parts/blockTools'
import { buffer, passage } from '../text/buffer'
import { cellOffset, cellOffsets, shownMarkdown, tableSpan, type CellPoint } from './cellText'
import { cellRanges } from './tableModel'
import { passageHighlights } from '../marks/threads'

function caret(table: HTMLTableElement, x: number, y: number) {
  const bounds = table.getBoundingClientRect()
  x = Math.max(bounds.left + 2, Math.min(bounds.right - 2, x))
  y = Math.max(bounds.top + 2, Math.min(bounds.bottom - 2, y))
  const point = document.caretPositionFromPoint?.(x, y)
  if (point && table.contains(point.offsetNode)) return { node: point.offsetNode, offset: point.offset }
  const range = document.caretRangeFromPoint?.(x, y)
  if (range && table.contains(range.startContainer))
    return { node: range.startContainer, offset: range.startOffset }
}

// A formula or an embed shows text that isn't in the Markdown of the cell.
const generated = '.fr-inline, .fr-embed'
function ownText(range: Range) {
  const copy = range.cloneContents()
  for (const element of copy.querySelectorAll(generated)) element.remove()
  return copy.textContent ?? ''
}

export function cellPoint(node: Node, offset: number): CellPoint | undefined {
  const element = node instanceof Element ? node : node.parentElement
  const cell = element?.closest('td, th')
  if (!(cell instanceof HTMLTableCellElement)) return
  const range = document.createRange()
  range.selectNodeContents(cell)
  const text = ownText(range)
  range.setEnd(node, offset)
  return {
    row: (cell.parentElement as HTMLTableRowElement).rowIndex,
    col: cell.cellIndex,
    text,
    offset: ownText(range).length,
  }
}

// The editors of open cells, by the element that has the focus.
export const cellFields = new WeakMap<Element, EditorView>()

// Moving to a cell selects its text for typing over. That is not a passage the
// user picked, so it opens no toolbar.
export const preselected = new WeakSet<Element>()

function selectedText(table: HTMLTableElement): [CellPoint, CellPoint] | undefined {
  const field = document.activeElement
  const open = field && table.contains(field) && field.closest('.fr-cell-editor')
  if (open) {
    const state = cellFields.get(field)?.state
    const point = cellPoint(open, 0)
    // An open equation has a field of its own.
    if (!state || !point || state.selection.main.empty || preselected.has(field)) return
    const value = state.doc.toString()
    const text = value.trim()
    const at = (pos: number) => ({
      ...point,
      text,
      editing: true,
      offset: Math.max(0, pos - value.length + value.trimStart().length),
    })
    return [at(state.selection.main.from), at(state.selection.main.to)]
  }
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  if (!table.contains(range.commonAncestorContainer)) return
  const first = cellPoint(range.startContainer, range.startOffset)
  const last = cellPoint(range.endContainer, range.endOffset)
  if (first && last) return [first, last]
}

// A native drag selects the rendered glyphs, not CodeMirror's replacement
// widget. Keep a single browser selection and map it back only for actions.
const grids = new WeakMap<HTMLTableElement, () => { start: number; markdown: string } | undefined>()

function rangesInCell(
  add: (range: Range) => void,
  cell: HTMLTableCellElement,
  raw: string,
  from: number,
  to: number,
) {
  if (from <= 0 && to >= raw.length) {
    const range = document.createRange()
    range.selectNodeContents(cell)
    add(range)
    return
  }
  const shown = shownMarkdown(raw)
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
  let cursor = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement!.closest(generated)) continue
    const base = cursor
    let first = -1,
      last = 0
    for (const pos of cellOffsets(shown.slice(base), node.textContent ?? '')) {
      cursor = base + pos.raw + 1
      if (cursor <= from) continue
      if (cursor > to) break
      if (first < 0) first = pos.visible
      last = pos.visible + 1
    }
    if (first >= 0) {
      const range = document.createRange()
      range.setStart(node, first)
      range.setEnd(node, last)
      add(range)
    }
    if (cursor >= to) break
  }
}

type Passages = (from: number, to: number) => { from: number; to: number }[]

/** Where the cells of the tables show passages of the note. */
export function cellsWith(view: EditorView, passages: Passages) {
  const found: Range[] = []
  for (const table of view.contentDOM.querySelectorAll<HTMLTableElement>('table.fr-grid')) {
    const grid = grids.get(table)?.()
    if (!grid) continue
    const { start, markdown } = grid
    for (const { from, to } of passages(start, start + markdown.length)) {
      let offset = start
      for (const [i, line] of markdown.split('\n').entries()) {
        if (offset >= to) break
        const base = offset
        offset += line.length + 1
        if (i === 1 || offset <= from) continue // The rule row has no visible cells.
        const row = table.rows[i === 0 ? 0 : i - 1]
        for (const [j, cell] of cellRanges(line).entries()) {
          const td = row?.cells[j]
          const at = base + cell.from
          if (!td || base + cell.to <= from || at >= to) continue
          rangesInCell((range) => found.push(range), td, line.slice(cell.from, cell.to), from - at, to - at)
        }
      }
    }
  }
  return found
}

/**
 * Marks passages of the note in the cells that show them, or none any more. Rendered grids
 * replace the source in CodeMirror. The Highlight API lets us mark the same glyphs without
 * moving focus or mutating cell DOM.
 */
export function markCells(view: EditorView, name: string, passages?: Passages) {
  if (typeof Highlight === 'undefined') return
  if (!passages) {
    CSS.highlights.delete(name)
    return
  }
  const highlight = new Highlight()
  for (const range of cellsWith(view, passages)) highlight.add(range)
  CSS.highlights.set(name, highlight)
}

/** What marks something in the cells, and does it again for a table that is drawn. */
export const cellMarkers = Facet.define<(view: EditorView) => void>()

export function highlightCells(view: EditorView) {
  const marks = view.state.field(passageHighlights)
  markCells(
    view,
    'folio-passages',
    marks.size
      ? (first, last) => {
          const found: { from: number; to: number }[] = []
          marks.between(first, last, (from, to) => void found.push({ from, to }))
          return found
        }
      : undefined,
  )
}

/** The place in the note of the text that a table shows at a point of the page. */
export function tableOffset(table: HTMLTableElement, x: number, y: number) {
  const grid = grids.get(table)?.()
  const at = caret(table, x, y)
  const point = at && cellPoint(at.node, at.offset)
  if (grid && point) return grid.start + cellOffset(grid.markdown, point, false)
}

export function selectedCells(view: EditorView) {
  const field = document.activeElement
  const table = field?.closest<HTMLTableElement>('.fr-grid')
  if (!table || !view.contentDOM.contains(table)) return
  const points = selectedText(table)
  if (!points) return
  const grid = grids.get(table)?.()
  if (!grid) return
  const span = tableSpan(grid.markdown, ...points)
  if (!span) return
  const anchor = grid.start + span.from,
    head = grid.start + span.to
  const [a, b] = points
  const single = a.row === b.row && a.col === b.col
  return {
    selection: { anchor, head },
    range: passage(view.state, anchor, head),
    single,
    bounds() {
      const selection = window.getSelection()
      const rects = selection?.rangeCount ? selection.getRangeAt(0).getClientRects() : []
      const viewport = view.scrollDOM.getBoundingClientRect()
      const rect = Array.from(rects).find(
        (r) => r.width && r.bottom > viewport.top && r.top < viewport.bottom,
      )
      return rect ? Object.assign(rect, { table: single ? 'cell' : 'cells' }) : null
    },
  }
}

export function tableSelection(
  table: HTMLTableElement,
  frame: HTMLElement,
  view: EditorView,
  start: () => number,
  source: () => string | undefined,
  commit: () => string,
  comment: EditorProps['onMediaComment'],
  signal: AbortSignal,
) {
  grids.set(table, () => {
    const markdown = source()
    if (markdown && !signal.aborted) return { start: start(), markdown }
  })
  for (const mark of view.state.facet(cellMarkers)) mark(view)
  function discuss(create: boolean) {
    const points = selectedText(table)
    const anchor = start()
    const before = view.state.doc
    // Commit the active input first. It may synchronously replace the grid.
    const markdown = commit()
    const span = points ? tableSpan(markdown, ...points) : { from: 0, to: markdown.length }
    if (!span || view.state.doc.sliceString(anchor, anchor + markdown.length) !== markdown) return
    const source = view.state.field(buffer)
    const range = passage(view.state, anchor + span.from, anchor + span.to)
    if (before === view.state.doc) comment(range, create)
    else {
      // Let the assistant receive the committed document before checking
      // that a selection from a freshly edited input is still attached.
      requestAnimationFrame(() => {
        if (view.dom.isConnected && view.state.field(buffer) === source) comment(range, create)
      })
    }
  }
  const button = frame.querySelector<HTMLButtonElement>(':scope > .fr-block-tools > .fr-comment')!
  button.onclick = () => discuss(false)
  function updateLabel() {
    const label = selectedText(table) ? 'Comment on selection' : 'Comment on table'
    if (button.title === label) return
    relabel(button, label)
  }
  document.addEventListener('selectionchange', updateLabel, { signal })
  table.addEventListener('select', updateLabel, { signal })
  table.addEventListener(
    'contextmenu',
    (event) => {
      // On a phone the text is still being selected.
      if (touchMenu(event) || event.shiftKey || !selectedText(table)) return
      if ((event.target as Element).closest('button, a, .fr-column-resize')) return
      event.preventDefault()
      event.stopPropagation()
      discuss(true)
    },
    { signal },
  )

  table.tabIndex = -1
  let dragged = false
  table.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 0 || !event.isPrimary) return
      dragged = false
      if (event.pointerType === 'touch') return
      const target = event.target as Element
      if (
        !target.closest('td, th') ||
        target.closest('button,a,summary,audio,video,.fr-embed,.fr-column-resize')
      )
        return
      const input = target.closest('.fr-cell-editor')
      const gesture = new AbortController()
      const until = AbortSignal.any([signal, gesture.signal])
      const stop = () => gesture.abort()
      window.addEventListener('pointerup', stop, { signal: until })
      window.addEventListener('pointercancel', stop, { signal: until })
      window.addEventListener('blur', stop, { signal: until })
      let base: ReturnType<typeof caret>
      window.addEventListener(
        'pointermove',
        (move) => {
          if (move.pointerId !== event.pointerId || !move.buttons) return
          if (!dragged) {
            if (Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY) < 3) return
            // Keep native text editing inside the input. Crossing its edge hands
            // the drag to the rendered table, which has a single text selection.
            if (input) {
              const box = input.getBoundingClientRect()
              if (
                move.clientX >= box.left &&
                move.clientX <= box.right &&
                move.clientY >= box.top &&
                move.clientY <= box.bottom
              )
                return
            }
            commit()
            if (signal.aborted) return
            table.focus({ preventScroll: true })
            table.setPointerCapture(move.pointerId)
            base = caret(table, event.clientX, event.clientY)
            dragged = true
          }
          const end = caret(table, move.clientX, move.clientY)
          if (base && end)
            window.getSelection()?.setBaseAndExtent(base.node, base.offset, end.node, end.offset)
        },
        { signal: until },
      )
    },
    { signal },
  )

  // CodeMirror draws its own selection even while the field of a cell has focus.
  // Collapse it before a table gesture, without revealing the Markdown.
  function clearPageSelection() {
    const selection = view.state.selection
    if (selection.ranges.length > 1 || !selection.main.empty)
      view.dispatch({ selection: { anchor: selection.main.head }, userEvent: 'table' })
  }
  table.addEventListener('focusin', clearPageSelection, { signal })
  table.addEventListener(
    'mousedown',
    (event) => {
      if (view.hasFocus) view.contentDOM.blur()
      if (event.button === 0 && !(event.target as Element).closest('.fr-cell-editor'))
        window.getSelection()?.removeAllRanges()
      clearPageSelection()
    },
    { signal, capture: true },
  )

  return () => dragged || (document.activeElement === table && !!selectedText(table))
}
