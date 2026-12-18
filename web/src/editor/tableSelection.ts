import type { EditorView } from '@codemirror/view'
import type { EditorProps } from '../types'
import { buffer } from './buffer'
import { commentButton } from './embeds'
import { tableSpan, type CellPoint } from './tableModel'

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

function cellPoint(node: Node, offset: number): CellPoint | undefined {
  const element = node instanceof Element ? node : node.parentElement
  const cell = element?.closest('td, th')
  if (!(cell instanceof HTMLTableCellElement)) return
  const prefix = document.createRange()
  prefix.selectNodeContents(cell)
  prefix.setEnd(node, offset)
  return {
    row: (cell.parentElement as HTMLTableRowElement).rowIndex,
    col: cell.cellIndex,
    text: cell.textContent ?? '',
    offset: prefix.toString().length,
  }
}

function selectedText(table: HTMLTableElement): [CellPoint, CellPoint] | undefined {
  const field = document.activeElement
  if (field instanceof HTMLTextAreaElement && table.contains(field)) {
    const point = cellPoint(field, 0)
    if (!point || field.selectionStart === field.selectionEnd) return
    const text = field.value.trim()
    const at = (pos: number) => ({
      ...point,
      text,
      offset: Math.max(0, pos - field.value.length + field.value.trimStart().length),
    })
    return [at(field.selectionStart), at(field.selectionEnd)]
  }
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  if (!table.contains(range.commonAncestorContainer)) return
  const first = cellPoint(range.startContainer, range.startOffset)
  const last = cellPoint(range.endContainer, range.endOffset)
  if (first && last) return [first, last]
}

export function tableSelection(
  table: HTMLTableElement,
  frame: HTMLElement,
  view: EditorView,
  start: () => number,
  commit: () => string,
  comment: EditorProps['onMediaComment'],
  signal: AbortSignal,
) {
  function discuss(create: boolean) {
    const points = selectedText(table)
    const anchor = start()
    const before = view.state.doc
    // Commit the active input first. It may synchronously replace the grid.
    const markdown = commit()
    const span = points ? tableSpan(markdown, ...points) : { from: 0, to: markdown.length }
    if (!span || view.state.doc.sliceString(anchor, anchor + markdown.length) !== markdown) return
    const source = view.state.field(buffer)
    const from = source.raw(anchor + span.from),
      to = source.raw(anchor + span.to)
    const range = { from, to, quote: source.text.slice(from, to) }
    if (before === view.state.doc) comment(range, create)
    else {
      // Let the assistant receive the committed document before checking
      // that a selection from a freshly edited input is still attached.
      requestAnimationFrame(() => {
        if (view.dom.isConnected && view.state.field(buffer) === source) comment(range, create)
      })
    }
  }
  const tools = document.createElement('span')
  tools.className = 'fr-picture-controls fr-table-comments'
  const button = commentButton('table', () => discuss(false))
  tools.append(button)
  frame.append(tools)
  function updateLabel() {
    const label = selectedText(table) ? 'Comment on selection' : 'Comment on table'
    if (button.title === label) return
    button.title = label
    button.setAttribute('aria-label', label)
  }
  document.addEventListener('selectionchange', updateLabel, { signal })
  table.addEventListener('select', updateLabel, { signal })
  table.addEventListener(
    'contextmenu',
    (event) => {
      if ((event.target as Element).closest('button, a, .fr-column-resize')) return
      event.preventDefault()
      event.stopPropagation()
      discuss(true)
    },
    { signal },
  )
  signal.addEventListener('abort', () => tools.remove(), { once: true })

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
      const input = target.closest('textarea')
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

  // CodeMirror draws its own selection even while a native input has focus.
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
      if (event.button === 0 && !(event.target instanceof HTMLTextAreaElement))
        window.getSelection()?.removeAllRanges()
      clearPageSelection()
    },
    { signal, capture: true },
  )

  return () => dragged || (document.activeElement === table && !!selectedText(table))
}
