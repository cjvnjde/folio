import { isolateHistory } from '@codemirror/commands'
import { ChangeSet, type EditorState, type StateEffect, type Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { isCallout } from '../../markdown/callouts'
import { enclosing, isOwnBlock } from '../../markdown/nodes'
import { revealBlock } from './reveal'
import { treeTo } from './syntax'
import type { Span } from './textChanges'

function below(state: EditorState, pos: number, skips: (node: SyntaxNode) => boolean) {
  const { doc } = state
  let end = pos
  const inner = treeTo(state, doc.length).resolveInner(pos, -1)
  for (let node: SyntaxNode | null = inner; node; node = node.parent) if (skips(node)) end = node.to
  return doc.lineAt(end).to
}

// Where a new block goes: below the line with the caret, or below the code or
// table that holds the caret, whose source must not be split in two. The rest of
// a callout would be a plain quote, so it goes below all of that.
export const insertionPoint = (state: EditorState, pos = state.selection.main.to) =>
  below(state, pos, (node) => isOwnBlock(node.name) || isCallout(state.doc, node))

/** The same for a picture, which gets the marks of a callout or a quote and stays in it. */
export const picturePoint = (state: EditorState) =>
  below(state, state.selection.main.to, (node) => isOwnBlock(node.name))

const markers = /^[ \t]*(?:(?:>|(?:[-+*]|\d+[.)])(?=[ \t])|\[[ xX]?\]|#{1,6}(?!#))[ \t]*)*$/

/** Whether a line has nothing but what marks its items, quotes or heading. */
export const isBare = (text: string) => markers.test(text)

/** The bare line with the caret, whose place a new block takes. In a callout, that is below. */
export function bareLine(state: EditorState): Span | null {
  const { doc, selection } = state
  const line = doc.lineAt(selection.main.to)
  const taken = (name: string) => isOwnBlock(name) || name === 'HorizontalRule'
  if (!line.length || !isBare(line.text)) return null
  let node: SyntaxNode | null = treeTo(state, line.to).resolveInner(line.to, -1)
  if (enclosing(node, taken)) return null
  while (node && !isCallout(doc, node)) node = node.parent
  return { from: node ? line.from - 1 : line.from, to: line.to }
}

// The line breaks that keep a new block apart from what is around it.
export function roomFor({ doc }: { doc: Text }, pos: number) {
  const line = doc.lineAt(pos)
  const above = line.number > 1 && doc.line(line.number - 1).length
  const below = line.number === doc.lines || doc.line(line.number + 1).length
  return { prefix: line.length ? '\n\n' : above ? '\n' : '', suffix: below ? '\n\n' : '\n' }
}

function put(
  view: EditorView,
  removal: ChangeSet,
  pos: number,
  text: string,
  select?: string | number,
  effects: StateEffect<unknown>[] = [],
) {
  const { state } = view
  const doc = removal.apply(state.doc)
  const { prefix, suffix } = roomFor({ doc }, pos)
  const insert = prefix + text + suffix
  const start = pos + prefix.length
  const anchor =
    select === undefined
      ? pos + insert.length
      : start + (typeof select === 'number' ? select : select ? text.indexOf(select) : text.indexOf('\n') + 1)
  const length = typeof select === 'string' ? select.length : 0
  view.dispatch({
    changes: removal.compose(ChangeSet.of({ from: pos, insert }, doc.length)),
    effects: length ? [revealBlock.of(anchor), ...effects] : effects,
    selection: { anchor, head: anchor + length },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.insert',
    scrollIntoView: true,
  })
  view.focus()
  return start
}

/**
 * Adds a block at a position. Selects some of its text, or puts the caret at an offset in
 * it. Returns where the block starts.
 */
export const putBlock = (
  view: EditorView,
  pos: number,
  text: string,
  select?: string | number,
  effects?: StateEffect<unknown>[],
) => put(view, view.state.changes(), pos, text, select, effects)

/** The same at the caret, in place of a line that is bare. */
export function addBlock(view: EditorView, text: string, select?: string | number) {
  const { state } = view
  const removal = state.changes(bareLine(state) ?? [])
  return put(view, removal, removal.mapPos(insertionPoint(state)), text, select)
}
