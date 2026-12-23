import { EditorState, type Text, type TransactionSpec } from '@codemirror/state'
import { keymap, type EditorView } from '@codemirror/view'
import { formatting } from './presentation'
import { revealBlock } from './reveal'

// An inline equation is edited as Markdown inside its line, `$x^2$`, beside a
// preview. Halfway through typing it often isn't valid: `$a $` and `$\$` are
// plain text, and `$$` alone on a line starts a block that takes in the rest
// of the note. Folio keeps the equation open anyway, and tidies it on leaving.

// The equation's Markdown between its dollar signs, or null for another block.
export function equationSource(doc: Text, range: { from: number; to: number }) {
  if (range.to - range.from > 4000) return null
  const text = doc.sliceString(range.from, range.to)
  return /^\$(?!\$)[^\n]*\$$/.test(text) ? text.slice(1, -1) : null
}

function openEquation(state: EditorState) {
  const range = state.facet(formatting)?.revealed
  const source = range ? equationSource(state.doc, range) : null
  return source === null ? null : { ...range!, source }
}

// Spaces and an unfinished command at the end would stop the Markdown from
// being an equation.
function tidy(source: string) {
  let text = source.trim()
  while (/(?<!\\)(?:\\\\)*\\$/.test(text)) text = text.slice(0, -1).trimEnd()
  return text
}

export function leaveEquation(view: EditorView) {
  const open = openEquation(view.state)
  const { main } = view.state.selection
  if (!open || main.from < open.from || main.to > open.to) return false
  view.dispatch({
    selection: { anchor: open.to },
    effects: revealBlock.of(null),
    userEvent: 'select',
    scrollIntoView: true,
  })
  return true
}

export const equations = [
  EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
    const open = openEquation(tr.startState)
    if (!open) return tr
    const { from, to, source } = open
    if (tr.docChanged) {
      // Deleting in an empty equation removes it.
      if (!source.trim() && tr.isUserEvent('delete'))
        return {
          changes: { from, to },
          selection: { anchor: from },
          effects: revealBlock.of(null),
          userEvent: 'delete',
          scrollIntoView: true,
        }
      const start = tr.changes.mapPos(from + 1, -1),
        end = tr.changes.mapPos(to - 1, 1)
      if (start !== end || tr.newDoc.sliceString(start - 1, end + 1) !== '$$') return tr
      return [tr, { changes: { from: start, insert: ' ' }, selection: { anchor: start }, sequential: true }]
    }
    const reveal = tr.effects.find((effect) => effect.is(revealBlock))
    const head = tr.selection?.main.head
    if (!reveal && (head === undefined || (head >= from && head <= to))) return tr
    const text = tidy(source)
    if (text === source) return tr
    return [
      tr,
      {
        changes: text ? { from: from + 1, to: to - 1, insert: text } : { from, to },
        effects: reveal ? undefined : revealBlock.of(null),
        sequential: true,
      },
    ]
  }),
  keymap.of([{ key: 'Escape', run: leaveEquation }]),
]
