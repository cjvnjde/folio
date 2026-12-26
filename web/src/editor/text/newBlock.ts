import { isolateHistory } from '@codemirror/commands'
import type { EditorState, StateEffect } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { enclosing, isOwnBlock } from '../../markdown/nodes'
import { revealBlock } from './reveal'
import { treeTo } from './syntax'

// Where a new block goes: below the line with the caret, or below the code or
// table that holds the caret, whose source must not be split in two.
export function insertionPoint(state: EditorState) {
  const pos = state.selection.main.to
  const block = enclosing(treeTo(state, pos).resolveInner(pos, -1), isOwnBlock)
  return state.doc.lineAt(block?.to ?? pos).to
}

// The line breaks that keep a new block apart from what is around it.
export function roomFor({ doc }: EditorState, pos: number) {
  const line = doc.lineAt(pos)
  const above = line.number > 1 && doc.line(line.number - 1).length
  const below = line.number === doc.lines || doc.line(line.number + 1).length
  return { prefix: line.length ? '\n\n' : above ? '\n' : '', suffix: below ? '\n\n' : '\n' }
}

// Selects some of the new text, or puts the caret at an offset in it. Returns
// where the new block starts.
export function putBlock(
  view: EditorView,
  pos: number,
  text: string,
  select?: string | number,
  effects: StateEffect<unknown>[] = [],
) {
  const { prefix, suffix } = roomFor(view.state, pos)
  const insert = prefix + text + suffix
  const start = pos + prefix.length
  const anchor =
    select === undefined
      ? pos + insert.length
      : start + (typeof select === 'number' ? select : select ? text.indexOf(select) : text.indexOf('\n') + 1)
  const length = typeof select === 'string' ? select.length : 0
  view.dispatch({
    changes: { from: pos, insert },
    effects: length ? [revealBlock.of(anchor), ...effects] : effects,
    selection: { anchor, head: anchor + length },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.insert',
    scrollIntoView: true,
  })
  view.focus()
  return start
}
