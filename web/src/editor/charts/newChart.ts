import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import sample from './chart.md?raw'
import { insertionPoint, putBlock } from '../text/newBlock'
import { blockAt, editView } from '../render/openView'
import { formatting } from '../text/presentation'
import { treeTo } from '../text/syntax'

// A new chart shows the first column with numbers of the table above it. The rest is
// chosen in its toolbar.
const block = '```folio-chart\ntype: column\n```'

/** The table that starts here, unless it is inside another block. */
export function tableAt(state: EditorState, from: number) {
  let node = syntaxTree(state).resolve(from, 1)
  while (node.parent && node.parent.name !== 'Document') node = node.parent
  if (node.name === 'Table' && node.from === from) return node
}

function add(view: EditorView, pos: number, text: string) {
  const start = putBlock(view, pos, text)
  const chart = { from: start + text.indexOf('```'), to: start + text.length }
  if (view.state.facet(formatting)) editView(view, chart)
  return start
}

/** Adds a chart below a table and opens its toolbar. One that is there already just opens. */
export function chartTable(view: EditorView, from: number) {
  const { state } = view
  const table = tableAt(state, from)
  if (!table) return
  const next = table.nextSibling
  if (next && blockAt(state.doc, next)?.kind === 'chart') editView(view, next)
  else add(view, table.to, block)
}

/** Adds a chart at the caret, with a table to begin with if the note has none. */
export function insertChart(view: EditorView) {
  const { state } = view
  const hasTable = treeTo(state, state.doc.length).topNode.getChild('Table')
  return add(view, insertionPoint(state), hasTable ? block : sample.trim())
}
