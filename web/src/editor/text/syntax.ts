import { ensureSyntaxTree, language, syntaxTree } from '@codemirror/language'
import type { ChangeSet, EditorState, StateCommand, Text } from '@codemirror/state'
import { TreeFragment, type ChangedRange, type Input, type Tree } from '@lezer/common'
import { markdownSupport } from '../../markdown/grammar'

// How long a command may wait for the parser, in milliseconds. With half a tree
// it would make the wrong edit. What is parsed stays parsed, so only the first
// command far down a very long note takes this long.
const limit = 500

/** The syntax tree, parsed at least as far as a position. Null if that takes too long. */
export const wholeTreeTo = (state: EditorState, pos: number) => ensureSyntaxTree(state, pos, limit)

/**
 * The syntax tree, parsed at least as far as a position. A long note is parsed
 * in steps, so syntaxTree() may end before the place a command changes. Pass
 * the end of the note to a command that also changes what follows, such as the
 * numbers of a list.
 */
export const treeTo = (state: EditorState, pos: number) => wholeTreeTo(state, pos) ?? syntaxTree(state)

type Target = Parameters<StateCommand>[0]

/**
 * What to run a command of CodeMirror on. Those read syntaxTree(), and a state
 * keeps the tree it was made with, so this makes a new state when that tree
 * ends before the position.
 */
export function parsedTo({ state, dispatch }: Target, pos: number): Target {
  if (syntaxTree(state).length >= pos) return { state, dispatch }
  treeTo(state, pos)
  const parsed = state.update({})
  dispatch(parsed)
  return { state: parsed.state, dispatch }
}

class TextInput implements Input {
  readonly lineChunks = false
  constructor(readonly doc: Text) {}
  get length() {
    return this.doc.length
  }
  chunk(from: number) {
    return this.doc.sliceString(from, Math.min(this.doc.length, from + 4096))
  }
  read(from: number, to: number) {
    return this.doc.sliceString(from, to)
  }
}

/** The syntax tree after some changes, up to a position. It reuses the tree before them. */
export function treeAfter(state: EditorState, tree: Tree, changes: ChangeSet, upto: number) {
  const ranges: ChangedRange[] = []
  changes.iterChangedRanges((fromA, toA, fromB, toB) => ranges.push({ fromA, toA, fromB, toB }))
  const fragments = TreeFragment.applyChanges(
    TreeFragment.addTree(tree, [], tree.length < state.doc.length),
    ranges,
  )
  const doc = changes.apply(state.doc)
  // A cell of a table has a grammar of its own.
  const { parser } = state.facet(language) ?? markdownSupport.language
  const parse = parser.startParse(new TextInput(doc), fragments, [{ from: 0, to: doc.length }])
  parse.stopAt(Math.min(upto, doc.length))
  for (let step = 0; step < 100_000; step++) {
    const done = parse.advance()
    if (done) return done
  }
  return null
}
