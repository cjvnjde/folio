import type { EditorView } from '@codemirror/view'
import { TableGrid } from './tableGrid'
import { cellValue, parseTable } from './tableModel'
import { tableSessions, type Session } from './tableSession'
import type { EditorProps } from '../types'
import './table.css'

// Puts the caret in the first cell of a new table. In Live Preview the grid
// takes it as soon as it is drawn, unless the user is already typing below.
export function openTable(view: EditorView, from: number, source: string, asSource: boolean) {
  const edit = cellValue(parseTable(source)!.rows[0], 0)
  if (asSource) {
    const anchor = from + source.indexOf(edit)
    return view.dispatch({ selection: { anchor, head: anchor + edit.length } })
  }
  const target = { row: 0, col: 0, edit, selectText: true }
  view.plugin(tableSessions)?.places.set(from, { source, target, inserted: view.state.doc })
}

/** Makes the table in a block editable once it is drawn. Returns what ends that. */
export function tableEditor(
  frame: HTMLElement,
  view: EditorView,
  start: () => number,
  source: string,
  comment: EditorProps['onMediaComment'],
): () => void {
  const body = frame.querySelector<HTMLElement>(':scope > .fr-body')!
  let grid: TableGrid | undefined
  let disposed = false
  const observer = new MutationObserver(() => {
    observer.disconnect()
    body.style.minHeight = ''
    const table = body.querySelector<HTMLTableElement>(':scope > table:only-child')
    const sessions = view.plugin(tableSessions)
    if (!table || !sessions || !frame.isConnected || view.state.readOnly) return
    const model = parseTable(source)
    // Inline HTML can alter table structure. Only enable edits on an exact
    // correspondence between the sanitized rows and the parsed GFM cells.
    if (!model || table.rows.length !== model.rows.length) return
    for (const row of table.rows) if (row.cells.length !== model.rules.length) return
    const from = start(),
      old = sessions.places.get(from)
    const session: Session = old?.source === source ? old : { source }
    if (!session.target) sessions.places.delete(from)
    grid = new TableGrid({ frame, table, model, view, start, session, sessions, comment })
  })
  observer.observe(body, { childList: true })
  // posAtDOM becomes valid after CodeMirror has attached the widget. Keep the
  // old block's height while the rendering worker is pending to avoid a jump.
  queueMicrotask(() => {
    if (disposed || grid || !frame.isConnected) return
    const session = view.plugin(tableSessions)?.places.get(start())
    if (session?.source === source && session.height) body.style.minHeight = `${session.height}px`
  })
  return () => {
    disposed = true
    observer.disconnect()
    grid?.destroy()
  }
}
