import { isolateHistory, redo, undo } from '@codemirror/commands'
import type { StateEffect, Transaction } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { commandsFor } from '../../ui/commands'
import { forInputMethod } from '../../ui/inputMethod'
import { typesText } from '../../ui/shortcuts'
import { iconButton } from '../parts/blockTools'
import { cellEditor, clicked, type CellEditor } from './cellEditor'
import { primeTable } from '../render/compile'
import { renderPart } from '../render/renderPart'
import { resizeBlock } from '../render/layout'
import { chartTable, tableAt } from '../charts/newChart'
import { liveData, maxTableCells } from '../charts/liveData'
import { workspace } from '../text/presentation'
import { revealBlock } from '../text/reveal'
import { TableColumns } from './tableColumns'
import { tableGrips } from './tableGrips'
import { tableMenu } from './tableMenu'
import {
  applied,
  cellChange,
  cellValue,
  changeSource,
  changeTable,
  fillCells,
  parseTable,
  setCell,
  tableChanges,
  type Axis,
  type TableChange,
  type TableModel,
} from './tableModel'
import { cellMarkers, tableSelection } from './tableSelection'
import { keepInside, type OpenCell, type Session, type TableSessions, type Target } from './tableSession'
import type { EditorProps } from '../types'
import { pastedCells } from '../typing/pastedCells'

type Cell = HTMLTableCellElement

// During a plain cell transaction CodeMirror can keep the existing grid,
// including its scroll position and grips. Only the originating DOM qualifies.
const updating = new WeakMap<HTMLElement, string>()
export function updatingTable(host: HTMLElement, source: string) {
  return updating.get(host) === source
}

// Text that looks the same in Markdown and on the page.
const plainText = /^[\p{L}\p{M}\p{N}\p{Extended_Pictographic} .,!?:+()-]*$/u
const isPlain = (text: string) => plainText.test(text) && !/www\./i.test(text)

const position = (cell: Cell) => ({
  row: (cell.parentElement as HTMLTableRowElement).rowIndex,
  col: cell.cellIndex,
})

interface Options {
  frame: HTMLElement
  table: HTMLTableElement
  model: TableModel
  view: EditorView
  /** Where the table begins in the note. */
  start: () => number
  session: Session
  sessions: TableSessions
  comment: EditorProps['onMediaComment']
}

/**
 * Makes a drawn table editable. A gesture, including one that saves the open
 * cell and adds a row, is one change of the note. The text of a cell is never
 * read back from the page.
 */
export class TableGrid {
  private readonly frame: HTMLElement
  private readonly body: HTMLElement
  private readonly table: HTMLTableElement
  private readonly model: TableModel
  private readonly view: EditorView
  private readonly start: () => number
  private readonly session: Session
  private readonly sessions: TableSessions
  private readonly columns: TableColumns
  private readonly grips: ReturnType<typeof tableGrips>
  private readonly events = new AbortController()
  // Whether text is selected in the table, rather than a cell.
  private readonly hasText: () => boolean
  // The cell with the focus, or the one that Tab goes to.
  private current: Cell
  private marked: Cell[] = []
  private editor?: CellEditor
  private opened?: OpenCell
  private closeMenu?: () => void
  // Draws the text of the open cell once it closes, if the note has it already.
  private drawLater?: () => void

  constructor({ frame, table, model, view, start, session, sessions, comment }: Options) {
    this.frame = frame
    this.body = table.parentElement!
    this.table = table
    this.model = model
    this.view = view
    this.start = start
    this.session = session
    this.sessions = sessions
    this.current = table.rows[0].cells[0]
    this.current.tabIndex = 0
    table.classList.add('fr-grid')
    this.offerChart()
    this.grips = tableGrips(table, (cell, axis) => {
      const isOpen = this.grips[axis].getAttribute('aria-expanded') === 'true'
      this.select({ ...position(cell), menu: isOpen ? undefined : axis })
    })
    // The text of an open cell can need more lines now, or fewer.
    this.columns = new TableColumns(table, view, this.range, () => this.editor?.fit())
    this.hasText = tableSelection(
      table,
      frame,
      view,
      start,
      // Text that isn't in the note yet has no place there.
      () => (this.editor?.changed ? undefined : session.source),
      () => {
        this.select()
        return session.source
      },
      comment,
      this.events.signal,
    )
    this.listen()
    if (session.left) this.body.scrollLeft = session.left
    this.grips.place(this.current)
    this.resume()
  }

  destroy() {
    this.events.abort()
    this.closeMenu?.()
    this.columns.destroy()
    this.grips.remove()
    if (!this.editor) return
    this.previewCell()
    this.sessions.abandon(this.opened!)
    this.editor.close()
  }

  private range = () => {
    const from = this.start()
    return { from, to: from + this.session.source.length }
  }
  private value({ row, col } = position(this.current)) {
    return cellValue(this.model.rows[row], col)
  }
  // Charts follow what is typed in a cell.
  private previewCell(value?: string) {
    const cell = value === undefined ? undefined : { from: this.start(), ...position(this.current), value }
    this.view.plugin(liveData)?.previewCell(cell)
  }

  private offerChart() {
    const { frame, table, view, start } = this
    const tools = frame.querySelector(':scope > .fr-block-tools')
    if (!tools || table.rows.length * table.rows[0].cells.length > maxTableCells) return
    if (!tableAt(view.state, start())) return
    const button = iconButton('Add chart', 'chart', () => {
      const from = start()
      this.select()
      chartTable(view, from)
    })
    tools.insertBefore(button, tools.querySelector('.fr-source'))
    this.events.signal.addEventListener('abort', () => button.remove(), { once: true })
  }

  // Goes on in the cell that was selected before the table was drawn again.
  private resume() {
    const { model, session, sessions, view } = this
    const { target } = session
    const fresh = view.hasFocus && session.inserted === view.state.doc
    session.inserted = undefined
    const free = sessions.resume(session) || document.activeElement === document.body
    if (!target || (!fresh && !free)) return
    keepInside(target, model)
    this.activate(target)
  }

  private mark(cells: Iterable<Cell>) {
    for (const cell of this.marked) cell.removeAttribute('aria-selected')
    this.marked = [...cells]
    for (const cell of this.marked) cell.setAttribute('aria-selected', 'true')
  }

  // Shows what is selected, without saving anything.
  private activate(next?: Target) {
    const { session, sessions, table } = this
    session.target = next
    if (!next) {
      this.mark([])
      delete table.dataset.selection
      sessions.places.delete(this.start())
      return
    }
    const { row, col, menu, edit } = next
    this.current.tabIndex = -1
    this.current = table.rows[row].cells[col]
    this.current.tabIndex = 0
    this.grips.place(this.current)
    table.dataset.selection = menu ?? 'cell'
    if (menu === 'row') this.mark(table.rows[row].cells)
    else if (menu === 'column') this.mark(Array.from(table.rows, (line) => line.cells[col]))
    else this.mark([this.current])
    sessions.places.set(this.start(), session)
    if (next.reveal) {
      this.current.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      next.reveal = false
    }
    if (menu) this.openMenu(menu, row, col)
    else if (edit !== undefined) this.edit(next)
    else this.current.focus({ preventScroll: true })
  }
  private edit(target: Target) {
    this.editor = cellEditor(this.current, this.view, target, this.value(), {
      typed: (text) => this.previewCell(text),
      formatted: (before) => this.keep(before),
    })
    this.editor.menus.addEventListener('focusout', this.left)
    this.opened = this.sessions.open(this.session, target, this.start())
  }
  // Puts a format into the note while the cell stays open: the toolbar of a selection is only for
  // text that is there. What was typed `before` it is a step of its own to undo.
  private keep(before: string) {
    const editor = this.editor!
    this.store(before)
    this.store(editor.text)
    editor.saved()
    this.redraw()
  }
  // Draws the current cell again once its field closes, as its text is in the note already.
  private redraw() {
    const { current, events, model, view } = this
    const { row, col } = position(current)
    const cells = model.rows[row]
    const text = cells[col]
    const { props, others } = view.state.facet(workspace)!
    const host = document.createElement('div')
    const drawn = renderPart(host, `| |\n| - |\n| ${text} |`, props(), events.signal, others).then(
      () => host.querySelector('td')!.childNodes,
      () => [text],
    )
    this.drawLater = () =>
      void drawn.then((nodes) => {
        if (events.signal.aborted || cells[col] !== text) return
        this.show(current, ...nodes)
        for (const mark of view.state.facet(cellMarkers)) mark(view)
      })
  }
  // Puts the text of the open cell into the note, as a step of its own. Says whether it is new.
  private store(text: string) {
    const { model, session } = this
    const { row, col } = position(this.current)
    if (!setCell(model.rows[row], col, text)) return false
    const change = cellChange(session.source, row, col, model.rows[row])
    session.source = applied(session.source, change)
    this.change([change], true)
    return true
  }
  // Puts copied cells into the current one and those after it.
  private fill(copied: string[][]) {
    const { row, col } = position(this.current)
    // Undo brings back what was typed there.
    if (this.editor && this.store(this.editor.text)) this.redraw()
    const source = fillCells(this.session.source, row, col, copied)
    const widths = this.columns.widths?.slice()
    const { length } = parseTable(source)!.rules
    while (widths && widths.length < length) widths.push(widths.at(-1)!)
    this.rewrite(source, { row, col, reveal: true }, widths)
  }
  private show(cell: Cell, ...content: (Node | string)[]) {
    // The field would lose the focus if it was put back.
    const stays = '.fr-table-grip, .fr-column-resize, .fr-cell-editor'
    for (const node of [...cell.childNodes])
      if (!(node instanceof Element && node.matches(stays))) node.remove()
    cell.prepend(...content)
  }
  private openMenu(axis: Axis, row: number, col: number) {
    const { columns, grips, model } = this
    const [index, count] = axis === 'column' ? [col, model.rules.length] : [row, model.rows.length]
    this.closeMenu = tableMenu(grips[axis], axis, index, count, (action) => {
      if (!action || action === 'fit') {
        if (action === 'fit') columns.fit(col)
        this.select({ row, col })
        return
      }
      const widths = columns.widths?.slice()
      const source = changeSource(this.session.source, axis, index, action)
      const target = changeTable(model, axis, index, action, widths)
      this.rewrite(source, { row, col, [axis === 'row' ? 'row' : 'col']: target, reveal: true }, widths)
    })
  }

  /** Selects something else. `text` goes into the current cell, unless it is null. */
  private select(next?: Target, text = this.editor?.text ?? null) {
    const { model, session } = this
    const { row, col } = position(this.current)
    this.close()
    if (text === null || !setCell(model.rows[row], col, text)) return this.activate(next)
    const change = cellChange(session.source, row, col, model.rows[row])
    // Rich cells still go through the isolated Markdown renderer.
    const plain =
      isPlain(change.insert) &&
      !this.current.querySelector(':scope > :not(.fr-table-grip, .fr-column-resize, .folio-field)')
    this.write(applied(session.source, change), [change], next, { plain })
  }
  // Puts the table into the note after its rows or columns have changed.
  private rewrite(source: string, next: Target, widths?: number[]) {
    const { columns, session } = this
    this.close()
    if (source === session.source) {
      if (widths) columns.use(widths)
      this.activate(next)
      return
    }
    this.write(source, tableChanges(session.source, source), next, { widths })
  }
  private close() {
    this.closeMenu?.()
    this.closeMenu = undefined
    if (!this.editor) return
    this.previewCell()
    this.sessions.close()
    this.editor.close()
    this.editor = undefined
    this.drawLater?.()
    this.drawLater = undefined
  }

  // The change usually destroys this grid, and the next one resumes there. The
  // grid stays when only the plain text of a cell differs.
  private write(
    source: string,
    changes: TableChange[],
    next?: Target,
    { plain = false, widths }: { plain?: boolean; widths?: number[] } = {},
  ) {
    const { columns, current, events, frame, session, sessions } = this
    const anchor = this.start()
    session.target = next
    session.source = source
    this.keepScroll()
    sessions.places.set(anchor, session)
    const size = widths && {
      from: anchor,
      to: anchor + source.length,
      kind: 'table' as const,
      size: columns.sized(widths),
    }
    this.change(changes, plain, size && resizeBlock.of(size))
    if (events.signal.aborted) return sessions.standIn(session, anchor)
    if (!plain || !frame.isConnected) return
    this.show(current, changes[0].insert)
    this.activate(next)
    primeTable(source, events.signal)
  }
  // Changes the note to `session.source`, with this grid still in it if it `stays`.
  private change(changes: TableChange[], stays: boolean, effects?: StateEffect<unknown>) {
    const { frame, session, view } = this
    const anchor = this.start()
    const host = frame.closest<HTMLElement>('.folio-rendered, .folio-inline-rendered')!
    if (stays) updating.set(host, session.source)
    try {
      view.dispatch({
        changes: changes.map(({ from, to, insert }) => ({ from: anchor + from, to: anchor + to, insert })),
        effects,
        annotations: isolateHistory.of('full'),
        userEvent: 'input.table',
      })
    } finally {
      updating.delete(host)
    }
  }
  private keepScroll() {
    this.session.height = this.body.offsetHeight
    this.session.left = this.body.scrollLeft
  }

  // Hands the caret back to the text above or below the table.
  private leave(below: boolean) {
    const { view } = this
    const { doc } = view.state
    const { from, to } = this.range()
    const line = doc.lineAt(below ? to : from)
    let anchor = below ? to : from
    if (below && line.number < doc.lines) anchor = doc.line(line.number + 1).from
    if (!below && line.number > 1) anchor = doc.line(line.number - 1).to
    this.select()
    view.dispatch({ selection: { anchor }, scrollIntoView: true, userEvent: 'select' })
    view.focus()
  }
  private showSource() {
    const { view } = this
    const anchor = this.start()
    this.select()
    view.dispatch({ selection: { anchor }, effects: [revealBlock.of(anchor), view.scrollSnapshot()] })
    view.focus()
  }

  // Undo keeps the cell selected, although it replaces the table.
  private travel(command: typeof undo) {
    const { session, sessions, view } = this
    const dispatch = (tr: Transaction) => {
      const snapshot = view.scrollSnapshot().map(tr.changes)
      const { from, to } = this.range()
      const mapped = tr.changes.mapPos(from, -1)
      if (tr.changes.touchesRange(from, to)) {
        session.source = tr.newDoc.sliceString(mapped, tr.changes.mapPos(to, 1))
        this.keepScroll()
        sessions.places.delete(from)
        view.dispatch(tr)
        sessions.places.set(mapped, session)
      } else view.dispatch(tr)
      if (snapshot) view.dispatch({ effects: snapshot })
      // Undoing the table itself hands the caret back to the text.
      if (!session.source.trim()) {
        sessions.places.delete(mapped)
        view.focus()
      } else sessions.standIn(session, mapped)
    }
    command({ state: view.state, dispatch })
  }

  // Saves the open cell once the focus is neither in the table nor in the menus of the cell.
  private left = () =>
    queueMicrotask(() => {
      const { editor, events, frame, table } = this
      if (events.signal.aborted || !frame.isConnected || this.closeMenu) return
      const { activeElement } = document
      if (table.contains(activeElement) || editor?.menus.contains(activeElement)) return
      // What opens from the toolbar of an equation is elsewhere on the page.
      if (editor?.inEquation && activeElement?.closest('.menu')) return
      this.select()
    })
  private listen() {
    const { events, frame, table } = this
    const { signal } = events
    const on = <T extends keyof HTMLElementEventMap>(type: T, run: (event: HTMLElementEventMap[T]) => void) =>
      table.addEventListener(type, run, { signal })
    on('pointerover', (event) => {
      const cell = this.cellOf(event)
      if (cell && !this.closeMenu) this.grips.place(cell)
    })
    on('pointerleave', () => {
      if (this.marked.length) this.grips.place(this.current)
    })
    on('mousedown', (event) => {
      if (this.cellOf(event) || event.button === 2) event.preventDefault()
    })
    on('click', (event) => {
      const cell = this.cellOf(event)
      if (!cell || this.hasText()) return
      const place = position(cell)
      this.select({ ...place, ...clicked(cell, event, this.model.rows[place.row]) })
    })
    on('focusin', ({ target }) => {
      if (target === this.current && !this.marked.length) this.activate(position(this.current))
    })
    on('focusout', this.left)
    on('keydown', (event) => {
      const { current, editor } = this
      if (event.defaultPrevented || forInputMethod(event)) return
      if (event.target !== current && event.target !== editor?.field) return
      if (editor ? this.typingKey(event, editor) : this.cellKey(event)) event.preventDefault()
    })
    // Before the editor of an open cell takes them for text.
    table.addEventListener(
      'paste',
      (event) => {
        const { current, editor } = this
        const { clipboardData, target } = event
        const isOpen = editor && !editor.inEquation && editor.field.contains(target as Node)
        const copied = clipboardData && (isOpen || target === current) && pastedCells(clipboardData)
        if (!copied) return
        event.preventDefault()
        event.stopPropagation()
        this.fill(copied)
      },
      { capture: true, signal },
    )
    on('paste', (event) => {
      if (event.target !== this.current || !event.clipboardData?.types.includes('text/plain')) return
      event.preventDefault()
      this.select({ ...position(this.current), edit: event.clipboardData.getData('text/plain') })
    })
    const copy = (event: ClipboardEvent) => {
      if (this.hasText() || event.target !== this.current || !event.clipboardData) return
      event.preventDefault()
      event.clipboardData.setData('text/plain', this.value())
      if (event.type === 'cut') this.select(position(this.current), '')
    }
    on('copy', copy)
    on('cut', copy)
    // The buttons in a block keep the focus where it is, so blur alone cannot save.
    frame.addEventListener(
      'click',
      (event) => {
        if (!this.editor || !(event.target instanceof Element)) return
        if (event.target.closest('.fr-link, .folio-tag, .fr-action')) this.select(position(this.current))
        if (!event.target.closest('.fr-source')) return
        event.stopPropagation()
        this.showSource()
      },
      { capture: true, signal },
    )
  }
  // The cell that a pointer event is for, unless something in it has its own use of the event.
  private cellOf({ target }: Event) {
    if (!(target instanceof Element)) return
    if (target.closest('button, .fr-cell-editor, a, summary, audio, video, .fr-embed, .fr-column-resize'))
      return
    const cell = target.closest<Cell>('td, th')
    if (cell?.closest('table') === this.table) return cell
  }

  // Keys while a cell is being edited. True when the key was for the table.
  private typingKey(event: KeyboardEvent, editor: CellEditor) {
    const place = position(this.current)
    const { key, shiftKey } = event
    if (key === 'Escape') this.select(place, null)
    else if (key === 'Tab') return this.tab(shiftKey)
    else if (key === 'Enter') {
      const row = place.row + (shiftKey ? -1 : 1)
      const last = this.model.rows.length - 1
      this.select({ row: Math.min(last, Math.max(0, row)), col: place.col, reveal: true })
    } else {
      const command = historyCommand(event)
      if (command) {
        // With nothing to undo in the cell, it goes on with the note.
        if (editor.run(command) || editor.changed) return true
        this.select(place, null)
        this.travel(command)
      } else {
        // These commands of the app need the text in the note.
        if (commandsFor(event).some((id) => id === 'source' || id === 'save')) this.select(place)
        return false
      }
    }
    return true
  }
  // Keys while a cell is selected.
  private cellKey(event: KeyboardEvent) {
    const { row, col } = position(this.current)
    const { key, shiftKey } = event
    const mod = event.metaKey || event.ctrlKey
    const command = historyCommand(event)
    const last = { row: this.model.rows.length - 1, col: this.model.rules.length - 1 }
    if (key === 'Tab') return this.tab(shiftKey)
    if (command) this.travel(command)
    else if (key === ' ' && (shiftKey || mod)) this.select({ row, col, menu: shiftKey ? 'row' : 'column' })
    else if (key === 'Enter' || key === 'F2') this.select({ row, col, edit: this.value(), selectText: true })
    else if (key === 'Escape' || (key === 'ArrowDown' && row === last.row)) this.leave(true)
    else if (key === 'ArrowUp' && !row) this.leave(false)
    else if (key === 'ArrowUp') this.select({ row: row - 1, col, reveal: true })
    else if (key === 'ArrowDown') this.select({ row: row + 1, col, reveal: true })
    else if (key === 'ArrowLeft') this.select({ row, col: Math.max(0, col - 1), reveal: true })
    else if (key === 'ArrowRight') this.select({ row, col: Math.min(last.col, col + 1), reveal: true })
    else if (key === 'Backspace' || key === 'Delete') this.select({ row, col }, '')
    else if (typesText(event)) this.select({ row, col, edit: key })
    else return false
    return true
  }
  // Goes to the next cell, and adds a row after the last one.
  private tab(back: boolean) {
    const { editor, model } = this
    let { source } = this.session
    const { row, col } = position(this.current)
    const count = model.rules.length
    const index = row * count + col + (back ? -1 : 1)
    if (index < 0) {
      if (editor) this.select({ row, col })
      return !!editor
    }
    const next = { row: Math.floor(index / count), col: index % count }
    const adds = next.row >= model.rows.length
    if (adds) {
      if (editor && setCell(model.rows[row], col, editor.text))
        source = applied(source, cellChange(source, row, col, model.rows[row]))
      source = changeSource(source, 'row', row, 'after')
      changeTable(model, 'row', row, 'after')
    }
    const target = { ...next, edit: editor && this.value(next), selectText: true, reveal: true }
    if (adds) this.rewrite(source, target)
    else this.select(target)
    return true
  }
}

/** What a key asks the history for. */
export function historyCommand({ key, metaKey, ctrlKey, shiftKey }: KeyboardEvent) {
  if (!metaKey && !ctrlKey) return
  if (/^y$/i.test(key)) return redo
  if (/^z$/i.test(key)) return shiftKey ? redo : undo
}
