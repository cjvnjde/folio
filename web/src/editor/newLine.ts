import { StateField, Transaction, type EditorState } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'

const tall = Decoration.line({ class: 'folio-new-line' })

// An empty line in Live Preview is low, like the space between two blocks. One
// where an edit just put the caret is about to get text, so it has the height
// of text from the start and the first letter moves nothing below it. It stays
// that way when the caret merely leaves, since that would move the text too.
export const newLines = StateField.define<DecorationSet>({
  create: (state) => (state.doc.length ? Decoration.none : Decoration.set(tall.range(0))),
  update(lines, tr) {
    if (!tr.docChanged) return lines
    const { doc, selection } = tr.state
    if (tr.annotation(Transaction.remote)) return lines.map(tr.changes)
    const left = lineAt(tr.startState)
    lines = lines
      .update({ filter: (from) => from !== left })
      .map(tr.changes)
      .update({ filter: (from) => !doc.lineAt(from).length })
    const { head, empty } = selection.main
    const line = lineAt(tr.state)
    if (!empty || doc.lineAt(head).length || !touches(tr, head)) return lines
    return lines.update({ filter: (from) => from !== line, add: [tall.range(line)] })
  },
  provide: (field) => EditorView.decorations.from(field),
})

const lineAt = (state: EditorState) => state.doc.lineAt(state.selection.main.head).from

// An edit elsewhere, such as in a table cell, leaves the caret's line alone.
function touches(tr: Transaction, pos: number) {
  let found = false
  tr.changes.iterChangedRanges((_a, _b, from, to) => (found ||= from <= pos && pos <= to))
  return found
}
