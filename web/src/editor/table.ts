import { isolateHistory, redo, undo } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import { revealBlock } from './reveal'
import { tableMenu } from './tableMenu'
import {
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
  selectText?: boolean
  reveal?: boolean
}
interface Session {
  source: string
  target?: Target
  widths?: number[]
  height?: number
  left?: number
}

// Replacing Markdown destroys the widget synchronously. Carry the active cell
// and local presentation to the asynchronous preview, not into the Markdown.
const sessions = new WeakMap<EditorView, Map<number, Session>>()

function grid(
  table: HTMLTableElement,
  model: TableModel,
  view: EditorView,
  start: () => number,
  session: Session,
  saved: Map<number, Session>,
) {
  const body = table.parentElement!,
    frame = body.parentElement!
  const events = new AbortController(),
    { signal } = events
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
      input.oninput = () => {
        next.edit = input.value
        next.selectText = false
      }
      current.append(input)
      input.focus({ preventScroll: true })
      if (next.selectText) input.select()
    } else current.focus({ preventScroll: true })
  }

  // A gesture (including committing a pending cell and adding the next row on
  // Tab) is one document edit. Never read cell text back from the preview.
  function select(next?: Target, changed = false, cancel = false) {
    closeMenu?.()
    closeMenu = undefined
    if (field) {
      const { row, col } = position(current)
      if (!cancel && setCell(model.rows[row], col, field.value)) changed = true
      field.remove()
      field = undefined
    }
    if (changed) {
      const insert = serializeTable(model)
      if (insert !== session.source) {
        const from = start(),
          to = from + session.source.length
        session.target = next
        session.height = body.offsetHeight
        session.left = body.scrollLeft
        session.source = insert
        saved.set(from, session)
        view.dispatch({
          changes: { from, to, insert },
          annotations: isolateHistory.of('full'),
          userEvent: 'input.table',
        })
        return
      }
      applyWidths()
    }
    activate(next)
  }

  function applyWidths() {
    if (!session.widths) return
    table.style.tableLayout = 'fixed'
    let total = 0
    session.widths.forEach((width, col) => {
      header[col].style.width = `${width}px`
      total += width
    })
    table.style.width = `${total}px`
  }
  function fit(col: number) {
    const sizes = (session.widths ??= Array.from(header, (cell) => cell.offsetWidth))
    table.style.tableLayout = 'auto'
    table.style.width = 'max-content'
    for (const cell of header) cell.style.width = ''
    sizes[col] = Math.min(4096, header[col].offsetWidth)
    applyWidths()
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
            } else if (session.widths) saved.set(start(), session)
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
  table.onmousedown = (event) => {
    if (hit(event)) event.preventDefault()
  }
  table.onclick = (event) => {
    const cell = hit(event)
    if (cell) select(position(cell))
  }
  table.ondblclick = (event) => {
    const cell = hit(event)
    if (!cell) return
    const { row, col } = position(cell)
    select({ row, col, edit: cellValue(model.rows[row], col), selectText: true })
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
  frame.parentElement!.addEventListener(
    'click',
    (event) => {
      if (!field || !(event.target instanceof Element) || !event.target.closest('.fr-edit')) return
      event.stopPropagation()
      const anchor = start()
      select()
      view.dispatch({ selection: { anchor }, effects: [revealBlock.of(anchor), view.scrollSnapshot()] })
      view.focus()
    },
    { capture: true, signal },
  )

  table.onkeydown = (event) => {
    if (event.isComposing || (event.target !== current && event.target !== field)) return
    const { row, col } = position(current),
      { key, shiftKey } = event
    const mod = event.metaKey || event.ctrlKey
    const last = model.rows.length - 1,
      end = model.rules.length - 1
    if (key === 'Escape') {
      if (field) select({ row, col }, false, true)
      else current.blur()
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
    } else if (field) {
      if (mod && /^[es]$/i.test(key)) select({ row, col })
      return
    } else if (mod && /^(z|y)$/i.test(key)) {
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
        },
      })
    } else if (key === ' ' && (shiftKey || mod)) select({ row, col, menu: shiftKey ? 'row' : 'column' })
    else if (key === 'Enter' || key === 'F2')
      select({ row, col, edit: cellValue(model.rows[row], col), selectText: true })
    else if (key === 'ArrowUp') select({ row: Math.max(0, row - 1), col, reveal: true })
    else if (key === 'ArrowDown') select({ row: Math.min(last, row + 1), col, reveal: true })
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
    if (event.target !== current || !event.clipboardData) return
    event.preventDefault()
    const { row, col } = position(current)
    event.clipboardData.setData('text/plain', cellValue(model.rows[row], col))
  }

  if (session.widths?.length !== header.length) session.widths = undefined
  applyWidths()
  if (session.left) body.scrollLeft = session.left
  placeGrips(current)
  if (session.target && document.activeElement === document.body) {
    // Undo can remove the selected row or column.
    session.target.row = Math.min(session.target.row, table.rows.length - 1)
    session.target.col = Math.min(session.target.col, header.length - 1)
    activate(session.target)
  }
  return () => {
    events.abort()
    closeMenu?.()
    table.onpointerover = table.onpointerleave = table.onmousedown = table.onclick = table.ondblclick = null
    table.onkeydown = table.onpaste = table.oncopy = null
    rowGrip.remove()
    columnGrip.remove()
    field?.remove()
    for (const cell of header) cell.querySelector(':scope > .fr-column-resize')?.remove()
  }
}

export function tableEditor(
  frame: HTMLElement,
  view: EditorView,
  start: () => number,
  source: string,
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
    cleanup = grid(table, model, view, start, session, saved)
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
