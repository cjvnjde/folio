import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import type { EditorState, StateCommand } from '@codemirror/state'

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
