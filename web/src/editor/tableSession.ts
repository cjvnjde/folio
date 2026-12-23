import { isolateHistory } from '@codemirror/commands'
import type { ChangeSet, EditorState, Text } from '@codemirror/state'
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import { patience } from './compile'
import { Places } from './places'
import { treeTo } from './syntax'
import {
  cellAt,
  cellChange,
  cellStart,
  cellValue,
  parseTable,
  setCell,
  type Axis,
  type TableModel,
} from './tableModel'

/** What is selected in a table: a cell, or its row or column while their menu is open. */
export interface Target {
  row: number
  col: number
  menu?: Axis
  // The text of the cell while it is being edited.
  edit?: string
  caret?: number
  // Selects from the caret to here.
  end?: number
  selectText?: boolean
  reveal?: boolean
}
export interface Session {
  source: string
  target?: Target
  // The widths of the columns after one was added, removed or moved.
  widths?: number[]
  height?: number
  left?: number
  // The note right after the table was inserted.
  inserted?: Text
}

/** Undo can remove the selected row or column. */
export function keepInside(target: Target, { rows, rules }: TableModel) {
  target.row = Math.min(target.row, rows.length - 1)
  target.col = Math.min(target.col, rules.length - 1)
}
/** Takes over what was typed in the input of a cell. */
export function typeInto(target: Target, { value, selectionStart }: HTMLTextAreaElement) {
  target.edit = value
  target.caret = selectionStart
  target.end = undefined
  target.selectText = false
}
export const cellLabel = ({ row, col }: Target) => `Edit row ${row + 1}, column ${col + 1}`

export interface OpenCell {
  readonly session: Session
  readonly target: Target
  // Where the table and the cell begin in the note. See follow() for null.
  table: number
  at: number | null
  // The text of the cell in the note.
  saved: string
  // The row is too short to have the cell.
  missing: boolean
}

// Where a cell begins after an edit. Null when it was replaced together with the
// text around it, and undefined when its row was deleted.
function follow(at: number | null, changes: ChangeSet, before: Text) {
  let next = at === null ? null : changes.mapPos(at, 1)
  let deleted = false
  changes.iterChanges((from, to, _from, _to, inserted) => {
    if (at === null || from > at || to <= at) return
    if (from === at && !before.sliceString(from, to).includes('\n')) return
    next = null
    deleted = !inserted.length
  })
  return deleted ? undefined : next
}

// Whether the row has the same text next to the cell as before.
function sameRow(before: string[], after: string[] | undefined, col: number) {
  const rest = (cells: string[]) => cells.filter((_, i) => i !== col).join('|')
  return !!after && rest(before) === rest(after)
}

// Replacing Markdown destroys a table's widget at once, and so does scrolling it
// away. This keeps the selected cell for the next widget.
//
// What is typed in a cell reaches the note when the cell closes. Anything else
// that ends the editing has to save it here first: a change from another device,
// scrolling the table away, and leaving the note or the page.
export class TableSessions {
  readonly places = new Places<Session>()
  private cell?: OpenCell
  // Has the focus while no widget shows the selected cell.
  private stand?: HTMLTextAreaElement
  private events = new AbortController()

  constructor(private view: EditorView) {
    // The app saves the note or opens another one in the same events.
    const first = { capture: true, signal: this.events.signal }
    for (const type of ['beforeunload', 'pagehide', 'popstate'])
      window.addEventListener(type, this.save, first)
    const hide = () => {
      if (document.hidden) this.save()
    }
    document.addEventListener('visibilitychange', hide, first)
  }

  /** The grid shows an input for a cell, and keeps `target` up to date with it. */
  open(session: Session, target: Target, table: number) {
    const { row, col } = target
    const cells = parseTable(session.source)!.rows[row]
    this.cell = {
      session,
      target,
      table,
      at: table + cellStart(session.source, row, col),
      saved: cellValue(cells, col),
      missing: col >= cells.length,
    }
    return this.cell
  }
  /** The grid saved the open cell, or dropped its text. */
  close() {
    this.cell = undefined
  }
  /** The input went away together with its widget. */
  abandon(cell: OpenCell) {
    // The editor can be in the middle of an update.
    queueMicrotask(() => {
      if (this.cell === cell) this.save()
      if (this.cell === cell) this.cell = undefined
    })
  }

  /**
   * Takes what is typed until the next widget shows the selected cell. A worker
   * draws the table, and without the focus the text would go into the note.
   */
  standIn(session: Session, table: number) {
    const { target } = session
    const model = parseTable(session.source)
    if (!target || target.menu || !model || document.activeElement !== document.body) return
    keepInside(target, model)
    this.dismiss()
    this.open(session, target, table)
    const input = document.createElement('textarea')
    input.className = 'fr-cell-stand-in'
    input.setAttribute('aria-label', cellLabel(target))
    // The first key replaces a text that is selected.
    if (target.edit && !target.selectText) input.value = target.edit
    input.oninput = () => typeInto(target, input)
    input.onkeydown = (event) => {
      if (event.key === 'Tab' || event.key === 'Enter') event.preventDefault()
    }
    input.onblur = () => {
      session.target = undefined
      this.save()
      this.dismiss()
    }
    this.stand = input
    this.view.dom.append(input)
    input.focus({ preventScroll: true })
    if (target.caret !== undefined) input.setSelectionRange(target.caret, target.end ?? target.caret)
    // A table that can't be drawn hands the caret back to the text.
    setTimeout(() => {
      if (this.stand === input) this.view.focus()
    }, patience)
  }
  /** The widget of a table is there. True when it has to take over the focus. */
  resume(session: Session) {
    if (!this.stand || this.cell?.session !== session) return false
    this.dismiss()
    return true
  }
  private dismiss() {
    const { stand } = this
    if (!stand) return
    this.stand = undefined
    this.cell = undefined
    stand.onblur = null
    stand.remove()
  }

  /** Writes the open cell into the note. The next widget opens it again. */
  save = () => {
    const { cell, view } = this
    if (!cell || cell.target.edit === undefined || cell.target.edit === cell.saved) return
    const found = this.find(view.state, cell)
    if (!found) return
    const { from, source, model, row, col } = found
    if (!setCell(model.rows[row], col, cell.target.edit)) return
    const change = cellChange(source, row, col, model.rows[row])
    this.cell = undefined
    cell.session.source = source.slice(0, change.from) + change.insert + source.slice(change.to)
    this.places.set(from, cell.session)
    view.dispatch({
      changes: { from: from + change.from, to: from + change.to, insert: change.insert },
      annotations: isolateHistory.of('full'),
      userEvent: 'input.table',
    })
    if (this.stand) this.open(cell.session, cell.target, from)
  }

  update({ docChanged, changes, startState, state }: ViewUpdate) {
    if (!docChanged) return
    this.places.map(changes)
    const { cell } = this
    if (!cell) return
    cell.table = changes.mapPos(cell.table, 1)
    const at = follow(cell.at, changes, startState.doc)
    if (at === undefined) return this.close()
    cell.at = at
    const found = this.find(state, cell)
    if (!found) return
    // Keep the same cell open, even if there are more rows above it now.
    const { session, target, saved } = cell
    const { from, source, model, row, col } = found
    cell.table = from
    cell.at = from + cellStart(source, row, col)
    cell.saved = cellValue(model.rows[row], col)
    if (target.edit === saved) target.edit = cell.saved
    target.row = row
    target.col = col
    session.source = source
    this.places.set(from, session)
  }

  private find(state: EditorState, { session, table, at, target, missing }: OpenCell) {
    let node = treeTo(state, table + 1).resolve(table, 1)
    while (node.parent && node.name !== 'Table') node = node.parent
    if (node.name !== 'Table') return
    const { from, to } = node
    const source = state.sliceDoc(from, to)
    const model = parseTable(source)
    const place = at === null ? target : cellAt(source, at - from)
    if (!model || !place) return
    const { row } = place
    const col = missing ? target.col : place.col
    const { rows } = parseTable(session.source)!
    if (at === null && !sameRow(rows[row], model.rows[row], col)) return
    return { from, source, model, row, col }
  }

  destroy() {
    this.events.abort()
    this.dismiss()
    this.cell = undefined
  }
}

export const tableSessions = ViewPlugin.fromClass(TableSessions)
