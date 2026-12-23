import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'

/**
 * The syntax tree, parsed at least as far as a position. A long note is parsed
 * in steps, so syntaxTree() may end before the place a command changes. Pass
 * the end of the note to a command that also changes what follows, such as the
 * numbers of a list.
 */
export const treeTo = (state: EditorState, pos: number) =>
  ensureSyntaxTree(state, pos, 50) ?? syntaxTree(state)
