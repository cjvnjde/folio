import { isolateHistory, redo, undo } from '@codemirror/commands'
import type { Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { blankAt } from '../markdown/blank'
import type { EditorProps } from './types'
import { iconButton } from './blockTools'
import { chartTable, tableAt } from './liveChart'
import { liveData, maxTableCells } from './liveData'
import { sizesFor } from './layout'
import { preselected, tableSelection } from './tableSelection'
import { primeTable } from './render'
import { revealBlock } from './reveal'
import { tableMenu } from './tableMenu'
import {
  cellChange,
  cellValue,
  changeTable,
  parseTable,
  serializeTable,
  setCell,
  type Axis,
  type TableModel,
} from './tableModel'
import './table.css'

type Cell = HTMLTableCellElement
interface Target {
  row: number
  col: number
  menu?: Axis
  edit?: string
  caret?: number
  // Selects from the caret to here.
  end?: number
  selectText?: boolean
  reveal?: boolean
}
interface Session {
  source: string
  target?: Target
  widths?: number[]
  height?: number
  left?: number
  // The note right after the table was inserted.
  inserted?: Text
}

// Replacing Markdown destroys the widget synchronously. Carry the active cell
// and local presentation to the asynchronous preview, not into the Markdown.
const sessions = new WeakMap<EditorView, Map<number, Session>>()

// Puts the caret in the first cell of a new table. In Live Preview the grid
// takes it as soon as it is drawn, unless the user is already typing below.
export function openTable(view: EditorView, from: number, source: string, asSource: boolean) {
  const edit = cellValue(parseTable(source)!.rows[0], 0)
  if (asSource) {
    const anchor = from + source.indexOf(edit)
    return view.dispatch({ selection: { anchor, head: anchor + edit.length } })
  }
  const saved = sessions.get(view) ?? new Map<number, Session>()
  sessions.set(view, saved)
  const target = { row: 0, col: 0, edit, selectText: true }
  saved.set(from, { source, target, inserted: view.state.doc })
}

// During a plain cell transaction CodeMirror can keep the existing grid,
// including its scroll position and grips. Only the originating DOM qualifies.
const updating = new WeakMap<HTMLElement, string>()
export function updatingTable(host: HTMLElement, source: string) {
  return updating.get(host) === source
}

// Measure the clicked text before replacing it with the input. The editable
// value is Markdown, so account for inline delimiters absent from the preview.
function caretAt(cell: Cell, event: MouseEvent, value: string) {
  const point = document.caretPositionFromPoint?.(event.clientX, event.clientY)
  if (point && cell.contains(point.offsetNode)) {
    const range = document.createRange()
    range.selectNodeContents(cell)
    range.setEnd(point.offsetNode, point.offset)
    const prefix = range.toString()
    let offset = 0
    for (const char of prefix) {
      const index = value.indexOf(char, offset)
      if (index >= 0) offset = index + char.length
    }
    return offset
  }
  return value.length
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

function grid(
  table: HTMLTableElement,
  model: TableModel,
  view: EditorView,
  start: () => number,
  session: Session,
  saved: Map<number, Session>,
  comment: EditorProps['onMediaComment'],
) {
  const body = table.parentElement!,
    frame = body.parentElement!
  const events = new AbortController(),
    { signal } = events
  const data = view.plugin(liveData)
  const tools = frame.querySelector(':scope > .fr-block-tools')
  if (
    tools &&
    table.rows.length * table.rows[0].cells.length <= maxTableCells &&
    tableAt(view.state, start())
  ) {
    const chart = iconButton('Create live chart', 'chart', () => {
      const from = start()
      select()
      chartTable(view, from)
    })
    tools.insertBefore(chart, tools.querySelector('.fr-source'))
    signal.addEventListener('abort', () => chart.remove(), { once: true })
  }
  const header = table.rows[0].cells
  let current = header[0],
    field: HTMLTextAreaElement | undefined
  let closeMenu: (() => void) | undefined
  const selection: Cell[] = []
  table.classList.add('fr-grid')
  current.tabIndex = 0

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
    button.onclick = () => {
      const cell = button.parentElement as Cell
      select({ ...position(cell), menu: button.getAttribute('aria-expanded') === 'true' ? undefined : axis })
    }
    return button
  }
  const rowGrip = grip('row'),
    columnGrip = grip('column')
  function position(cell: Cell) {
    return { row: (cell.parentElement as HTMLTableRowElement).rowIndex, col: cell.cellIndex }
  }
  function placeGrips(cell: Cell) {
    const first = (cell.parentElement as HTMLTableRowElement).cells[0],
      top = header[cell.cellIndex]
    if (rowGrip.parentElement !== first) first.append(rowGrip)
    if (columnGrip.parentElement !== top) top.append(columnGrip)
  }
  function mark(cell: Cell) {
    selection.push(cell)
    cell.setAttribute('aria-selected', 'true')
  }
  function activate(next?: Target) {
    for (const cell of selection) cell.removeAttribute('aria-selected')
    selection.length = 0
    session.target = next
    delete table.dataset.selection
    if (!next) {
      if (!session.widths) saved.delete(start())
      return
    }
    const { row, col, menu, edit } = next
    current.tabIndex = -1
    current = table.rows[row].cells[col]
    current.tabIndex = 0
    placeGrips(current)
    table.dataset.selection = menu ?? 'cell'
    if (menu === 'row') for (const cell of table.rows[row].cells) mark(cell)
    else if (menu === 'column') for (const line of table.rows) mark(line.cells[col])
    else mark(current)
    saved.set(start(), session)
    if (next.reveal) {
      current.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      next.reveal = false
    }
    if (menu) {
      const column = menu === 'column',
        index = column ? col : row
      closeMenu = tableMenu(
        column ? columnGrip : rowGrip,
        menu,
        index,
        column ? header.length : table.rows.length,
        (action) => {
          if (!action || action === 'fit') {
            if (action === 'fit') fit(col)
            select({ row, col })
            return
          }
          const target = changeTable(model, menu, index, action, session.widths)
          select(column ? { row, col: target, reveal: true } : { row: target, col, reveal: true }, true)
        },
      )
    } else if (edit !== undefined) {
      const input = (field = document.createElement('textarea'))
      input.className = 'fr-cell-editor'
      input.setAttribute('aria-label', `Edit row ${row + 1}, column ${col + 1}`)
      input.value = edit
      // The editor overlays the preview so a click never changes column
      // widths. Let the row grow with wrapping, including pasted Markdown.
      const original = cellValue(model.rows[row], col)
      function fitInput() {
        current.style.height = ''
        // A textarea rounds fractional line heights and includes raw Markdown.
        // Keep the rendered row untouched until an edit needs another line.
        if (input.value === original) return
        const available = input.clientHeight
        if (input.scrollHeight > available + 1)
          current.style.height = `min(${input.scrollHeight + current.offsetHeight - available}px, 50dvh)`
      }
      const preview = () => data?.previewCell({ from: start(), row, col, value: input.value })
      if (edit !== original) preview()
      input.oninput = () => {
        preview()
        next.edit = input.value
        next.caret = input.selectionStart
        next.end = undefined
        next.selectText = false
        fitInput()
      }
      current.append(input)
      fitInput()
      input.focus({ preventScroll: true })
      if (next.selectText || next.end) {
        if (next.end) input.setSelectionRange(next.caret!, next.end)
        else input.select()
        preselected.add(input)
        const release = () => preselected.delete(input)
        input.addEventListener('keydown', release, { once: true })
        input.addEventListener('pointerdown', release, { once: true })
      } else if (next.caret !== undefined) input.setSelectionRange(next.caret, next.caret)
    } else current.focus({ preventScroll: true })
  }

  // A gesture (including committing a pending cell and adding the next row on
  // Tab) is one document edit. Never read cell text back from the preview.
  function select(next?: Target, changed = false, cancel = false) {
    closeMenu?.()
    closeMenu = undefined
    let patch: ReturnType<typeof cellChange> | undefined
    if (field) {
      data?.previewCell()
      const { row, col } = position(current)
      if (!cancel && setCell(model.rows[row], col, field.value) && !changed)
        patch = cellChange(session.source, row, col, model.rows[row])
      current.style.height = ''
      field.remove()
      field = undefined
    }
    if (changed || patch) {
      const { from, to, insert } = patch ?? {
        from: 0,
        to: session.source.length,
        insert: serializeTable(model),
      }
      const source = session.source.slice(0, from) + insert + session.source.slice(to)
      if (source !== session.source) {
        const anchor = start()
        session.target = next
        session.height = body.offsetHeight
        session.left = body.scrollLeft
        session.source = source
        saved.set(anchor, session)
        const host = frame.closest<HTMLElement>('.folio-rendered, .folio-inline-rendered')!
        // Rich cells still go through the isolated Markdown renderer.
        const plain =
          patch &&
          /^[\p{L}\p{M}\p{N}\p{Extended_Pictographic} .,!?:+()-]*$/u.test(insert) &&
          !/www\./i.test(insert) &&
          !current.querySelector(':scope > :not(.fr-table-grip, .fr-column-resize, .folio-field)')
        if (plain) updating.set(host, source)
        try {
          view.dispatch({
            changes: { from: anchor + from, to: anchor + to, insert },
            annotations: isolateHistory.of('full'),
            userEvent: 'input.table',
          })
        } finally {
          updating.delete(host)
        }
        if (plain && !signal.aborted && frame.isConnected) {
          const tools = current.querySelectorAll(':scope > .fr-table-grip, :scope > .fr-column-resize')
          current.replaceChildren(document.createTextNode(insert), ...tools)
          activate(next)
          primeTable(source, signal)
        }
        return
      }
      applyWidths()
    }
    activate(next)
  }

  const sizes = sizesFor.get(view)
  function persistWidths() {
    if (!sizes || !session.widths) return
    const from = start()
    const saved = sizes.get(from, 'table')
    sizes.set(from, from + session.source.length, 'table', {
      width: 0,
      fullWidth: saved?.fullWidth,
      height: saved?.height ?? 0,
      columns: session.widths,
    })
  }
  function loadLayout() {
    const size = sizes?.get(start(), 'table')
    table.style.height = size?.height ? size.height + 'px' : ''
    table.style.width = size?.fullWidth ? 'var(--ed-full)' : size?.width ? size.width + 'px' : ''
    table.style.tableLayout = ''
    for (const cell of header) cell.style.width = ''
    session.widths = size?.columns?.length === header.length ? size.columns.slice() : undefined
    applyWidths()
  }
  function applyWidths() {
    if (!session.widths) return
    table.style.tableLayout = 'fixed'
    let total = 0
    session.widths.forEach((width, col) => {
      header[col].style.width = `${width}px`
      total += width
    })
    if (sizes?.get(start(), 'table')?.fullWidth) {
      Array.from(header).forEach((cell, i) => {
        cell.style.width = (100 * session.widths![i]) / total + '%'
      })
      table.style.width = 'var(--ed-full)'
    } else table.style.width = `${total}px`
  }
  function fit(col: number) {
    const sizes = (session.widths ??= Array.from(header, (cell) => cell.offsetWidth))
    table.style.tableLayout = 'auto'
    table.style.width = 'max-content'
    for (const cell of header) cell.style.width = ''
    sizes[col] = Math.min(4096, header[col].offsetWidth)
    applyWidths()
    persistWidths()
    saved.set(start(), session)
  }
  for (const cell of header) {
    const handle = document.createElement('span')
    handle.className = 'fr-column-resize'
    handle.title = 'Resize column · Double-click to fit'
    handle.ondblclick = () => fit(cell.cellIndex)
    handle.onpointerdown = (event) => {
      if (event.button !== 0 || !event.isPrimary) return
      event.preventDefault()
      const col = cell.cellIndex,
        original = session.widths
      const sizes = original ?? Array.from(header, (item) => item.offsetWidth)
      const initial = sizes[col],
        total = sizes.reduce((sum, width) => sum + width, 0)
      handle.setPointerCapture(event.pointerId)
      handle.onpointermove = (move) => {
        if (move.pointerId !== event.pointerId) return
        const width = Math.min(4096, Math.max(64, Math.round(initial + move.clientX - event.clientX)))
        if (width === sizes[col]) return
        if (!session.widths) {
          session.widths = sizes
          applyWidths()
        }
        sizes[col] = width
        cell.style.width = `${width}px`
        table.style.width = `${total + width - initial}px`
      }
      handle.onpointerup =
        handle.onlostpointercapture =
        handle.onpointercancel =
          (end) => {
            if (end.pointerId !== event.pointerId) return
            handle.onpointerup =
              handle.onpointermove =
              handle.onlostpointercapture =
              handle.onpointercancel =
                null
            if (end.type !== 'pointerup') {
              sizes[col] = initial
              session.widths = original
              if (!original) {
                for (const item of header) item.style.width = ''
                table.style.tableLayout = table.style.width = ''
              } else applyWidths()
            } else if (session.widths) {
              persistWidths()
              saved.set(start(), session)
            }
          }
    }
    cell.append(handle)
  }

  function hit(event: Event) {
    const target = event.target
    if (
      !(target instanceof Element) ||
      target.closest('button, textarea, a, summary, audio, video, .fr-embed, .fr-column-resize')
    )
      return
    const cell = target.closest('td, th')
    if (cell instanceof HTMLTableCellElement && cell.closest('table') === table) return cell
  }
  table.onpointerover = (event) => {
    const cell = hit(event)
    if (cell && !closeMenu) placeGrips(cell)
  }
  table.onpointerleave = () => {
    if (selection.length) placeGrips(current)
  }
  const hasText = tableSelection(
    table,
    frame,
    view,
    start,
    () => {
      // A dirty textarea must be committed before it has source offsets.
      if (field) {
        const { row, col } = position(current)
        if (field.value !== cellValue(model.rows[row], col)) return
      }
      return session.source
    },
    () => {
      select()
      return session.source
    },
    comment,
    signal,
  )
  table.onmousedown = (event) => {
    if (hit(event) || event.button === 2) event.preventDefault()
  }
  table.onclick = (event) => {
    const cell = hit(event)
    if (!cell || hasText()) return
    const { row, col } = position(cell)
    const edit = cellValue(model.rows[row], col)
    select({ row, col, edit, ...(blankIn(cell, event, edit) ?? { caret: caretAt(cell, event, edit) }) })
  }
  table.addEventListener(
    'focusin',
    (event) => {
      if (event.target === current && !selection.length) activate(position(current))
    },
    { signal },
  )
  table.addEventListener(
    'focusout',
    () =>
      queueMicrotask(() => {
        if (!signal.aborted && frame.isConnected && !closeMenu && !table.contains(document.activeElement))
          select()
      }),
    { signal },
  )
  // Show source prevents mousedown focus changes, so blur alone cannot commit.
  frame.addEventListener(
    'click',
    (event) => {
      if (!field || !(event.target instanceof Element) || !event.target.closest('.fr-source')) return
      event.stopPropagation()
      const anchor = start()
      select()
      view.dispatch({ selection: { anchor }, effects: [revealBlock.of(anchor), view.scrollSnapshot()] })
      view.focus()
    },
    { capture: true, signal },
  )

  // Hands the caret back to the text above or below the table.
  function leave(below: boolean) {
    const from = start(),
      to = from + session.source.length
    const { doc } = view.state
    const line = doc.lineAt(below ? to : from)
    const anchor = below
      ? line.number < doc.lines
        ? doc.line(line.number + 1).from
        : to
      : line.number > 1
        ? doc.line(line.number - 1).to
        : from
    select()
    view.dispatch({ selection: { anchor }, scrollIntoView: true, userEvent: 'select' })
    view.focus()
  }

  table.onkeydown = (event) => {
    if (event.isComposing || (event.target !== current && event.target !== field)) return
    const { row, col } = position(current),
      { key, shiftKey } = event
    const mod = event.metaKey || event.ctrlKey
    // With nothing typed in the cell, undo goes on with the note.
    const history = mod && /^(z|y)$/i.test(key) && (!field || field.value === cellValue(model.rows[row], col))
    const last = model.rows.length - 1,
      end = model.rules.length - 1
    if (key === 'Escape') {
      if (field) select({ row, col }, false, true)
      else leave(true)
    } else if (key === 'Tab') {
      const index = row * (end + 1) + col + (shiftKey ? -1 : 1)
      if (index < 0) {
        if (!field) return
        select({ row, col })
      } else {
        const r = Math.floor(index / (end + 1)),
          c = index % (end + 1)
        if (r > last) changeTable(model, 'row', last, 'after')
        select(
          {
            row: r,
            col: c,
            reveal: true,
            edit: field ? cellValue(model.rows[r], c) : undefined,
            selectText: true,
          },
          r > last,
        )
      }
    } else if (key === 'Enter' && field) {
      select({ row: Math.min(last, Math.max(0, row + (shiftKey ? -1 : 1))), col, reveal: true })
    } else if (field && !history) {
      if (mod && /^[es]$/i.test(key)) select({ row, col })
      return
    } else if (history) {
      if (field) select({ row, col }, false, true)
      const command = shiftKey || key.toLowerCase() === 'y' ? redo : undo
      command({
        state: view.state,
        dispatch(tr) {
          const snapshot = view.scrollSnapshot().map(tr.changes)
          const from = start(),
            to = from + session.source.length
          if (tr.changes.touchesRange(from, to)) {
            const mapped = tr.changes.mapPos(from, -1)
            session.source = tr.newDoc.sliceString(mapped, tr.changes.mapPos(to, 1))
            session.height = body.offsetHeight
            session.left = body.scrollLeft
            if (mapped !== from) saved.delete(from)
            saved.set(mapped, session)
          }
          view.dispatch(tr)
          if (snapshot) view.dispatch({ effects: snapshot })
          // Undoing the table itself hands the caret back to the text.
          if (!session.source.trim()) {
            saved.delete(tr.changes.mapPos(from, -1))
            view.focus()
          }
        },
      })
    } else if (key === ' ' && (shiftKey || mod)) select({ row, col, menu: shiftKey ? 'row' : 'column' })
    else if (key === 'Enter' || key === 'F2')
      select({ row, col, edit: cellValue(model.rows[row], col), selectText: true })
    else if (key === 'ArrowUp' && !row) leave(false)
    else if (key === 'ArrowDown' && row === last) leave(true)
    else if (key === 'ArrowUp') select({ row: row - 1, col, reveal: true })
    else if (key === 'ArrowDown') select({ row: row + 1, col, reveal: true })
    else if (key === 'ArrowLeft') select({ row, col: Math.max(0, col - 1), reveal: true })
    else if (key === 'ArrowRight') select({ row, col: Math.min(end, col + 1), reveal: true })
    else if (key === 'Backspace' || key === 'Delete') select({ row, col }, setCell(model.rows[row], col, ''))
    else if (!mod && !event.altKey && key.length === 1) select({ row, col, edit: key })
    else return
    event.preventDefault()
  }
  table.onpaste = (event) => {
    if (event.target !== current || !event.clipboardData?.types.includes('text/plain')) return
    event.preventDefault()
    select({ ...position(current), edit: event.clipboardData.getData('text/plain') })
  }
  table.oncopy = (event) => {
    if (hasText() || event.target !== current || !event.clipboardData) return
    event.preventDefault()
    const { row, col } = position(current)
    event.clipboardData.setData('text/plain', cellValue(model.rows[row], col))
  }

  if (session.widths?.length !== header.length) session.widths = undefined
  if (session.widths) persistWidths()
  loadLayout()
  const unwatch = sizes?.listen(loadLayout)
  if (session.left) body.scrollLeft = session.left
  placeGrips(current)
  const fresh = view.hasFocus && session.inserted === view.state.doc
  session.inserted = undefined
  if (session.target && (fresh || document.activeElement === document.body)) {
    // Undo can remove the selected row or column.
    session.target.row = Math.min(session.target.row, table.rows.length - 1)
    session.target.col = Math.min(session.target.col, header.length - 1)
    activate(session.target)
  }
  return () => {
    unwatch?.()
    events.abort()
    closeMenu?.()
    table.onpointerover = table.onpointerleave = table.onmousedown = table.onclick = null
    table.onkeydown = table.onpaste = table.oncopy = null
    rowGrip.remove()
    columnGrip.remove()
    if (field) data?.previewCell()
    field?.remove()
    for (const cell of header) cell.querySelector(':scope > .fr-column-resize')?.remove()
  }
}

export function tableEditor(
  frame: HTMLElement,
  view: EditorView,
  start: () => number,
  source: string,
  comment: EditorProps['onMediaComment'],
): () => void {
  const body = frame.querySelector<HTMLElement>(':scope > .fr-body')!
  let cleanup: (() => void) | undefined
  let disposed = false
  const observer = new MutationObserver(() => {
    observer.disconnect()
    body.style.minHeight = ''
    const table = body.querySelector<HTMLTableElement>(':scope > table:only-child')
    if (!table || !frame.isConnected || view.state.readOnly) return
    const model = parseTable(source)
    // Inline HTML can alter table structure. Only enable edits on an exact
    // correspondence between the sanitized rows and the parsed GFM cells.
    if (!model || table.rows.length !== model.rows.length) return
    for (const row of table.rows) if (row.cells.length !== model.rules.length) return
    const from = start(),
      saved = sessions.get(view) ?? new Map<number, Session>()
    sessions.set(view, saved)
    const old = saved.get(from)
    const session: Session = old?.source === source ? old : { source }
    if (!session.target && !session.widths) saved.delete(from)
    cleanup = grid(table, model, view, start, session, saved, comment)
  })
  observer.observe(body, { childList: true })
  // posAtDOM becomes valid after CodeMirror has attached the widget. Keep the
  // old block's height while the rendering worker is pending to avoid a jump.
  queueMicrotask(() => {
    if (disposed || cleanup || !frame.isConnected) return
    const session = sessions.get(view)?.get(start())
    if (session?.source === source && session.height) body.style.minHeight = `${session.height}px`
  })
  return () => {
    disposed = true
    observer.disconnect()
    cleanup?.()
  }
}
