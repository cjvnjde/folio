import { indentUnit } from '@codemirror/language'
import type { ChangeSpec, EditorState, Line, StateCommand } from '@codemirror/state'
import { isOwnBlock } from '../../markdown/nodes'
import { formatting } from '../text/presentation'
import { treeTo } from '../text/syntax'

// Each line of code in a quote starts with the marks of the quote. Without them, the code
// would end there.

// The code that a line is a part of, and how long the marks are. The line with the fence
// above the code is no such line.
function codeLine(state: EditorState, line: Line) {
  const marks = /^(?:[ \t]*>[ \t]?)+/.exec(line.text)?.[0]
  if (!marks) return null
  const { name, parent } = treeTo(state, line.to).resolveInner(line.from + marks.lastIndexOf('>'), 1)
  return name === 'QuoteMark' && isOwnBlock(parent!.name) ? { block: parent!, marks: marks.length } : null
}

/** Enter starts the next line with the same marks and indentation. */
export const breakCode: StateCommand = ({ state, dispatch }) => {
  const { from, to } = state.selection.main
  const line = state.doc.lineAt(from)
  const marks = codeLine(state, line)?.marks ?? 0
  if (!marks || from < line.from + marks) return false
  const spaces = /^[ \t]*/.exec(state.sliceDoc(line.from + marks, from))![0]
  const insert = state.lineBreak + line.text.slice(0, marks) + spaces
  dispatch(
    state.update({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length },
      scrollIntoView: true,
      userEvent: 'input',
    }),
  )
  return true
}

/** Backspace at the start of a line takes the marks away with the line break, where they are hidden. */
export const joinCode: StateCommand = ({ state, dispatch }) => {
  const { doc, selection } = state
  const { head, empty } = selection.main
  const line = doc.lineAt(head)
  const code = codeLine(state, line)
  if (!code || !empty || head !== line.from + code.marks || !state.facet(formatting)) return false
  const above = doc.line(line.number - 1)
  let changes = { from: above.to, to: head }
  if (!codeLine(state, above)) {
    // An empty first line goes, and code without any text goes as a whole.
    if (head < line.to) return true
    const { from, to } = code.block
    changes =
      doc.lineAt(to).number > line.number + 1 ? { from: head, to: head + line.length + 1 } : { from, to }
  }
  // Another rule would only delete the marks.
  dispatch(state.update({ changes, scrollIntoView: true, userEvent: 'delete.backward', filter: false }))
  return true
}

function indent(change: (state: EditorState, at: number) => ChangeSpec, userEvent: string): StateCommand {
  return ({ state, dispatch }) => {
    const { doc, selection } = state
    const { from, to } = selection.main
    const edits: ChangeSpec[] = []
    for (let { number } = doc.lineAt(from); number <= doc.lineAt(to).number; number++) {
      const line = doc.line(number)
      const code = codeLine(state, line)
      if (!code) return false
      edits.push(change(state, line.from + code.marks))
    }
    const changes = state.changes(edits)
    dispatch(state.update({ changes, selection: selection.map(changes, 1), userEvent }))
    return true
  }
}

export const indentCode = indent((state, from) => ({ from, insert: state.facet(indentUnit) }), 'input.indent')

export const outdentCode = indent((state, from) => {
  const spaces = /^(?:\t| *)/.exec(state.sliceDoc(from, from + state.facet(indentUnit).length))![0]
  return { from, to: from + spaces.length }
}, 'delete.dedent')
