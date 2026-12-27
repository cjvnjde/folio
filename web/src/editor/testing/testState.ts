import { history } from '@codemirror/commands'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import { markdownSupport } from '../../markdown/grammar'
import { typedSymbols, withFormatting } from '../typing/conversion'
import { editingRules } from '../typing/editingRules'
import { preview } from '../preview/preview'
import type { EditorProps } from '../types'

// For tests: a note in Live Preview with the rules that every edit goes through.
// A "‸" in the text marks the caret, and two of them mark a selection.
export function editorState(marked: string, props: Partial<EditorProps> = {}) {
  const [before, middle = '', after] = marked.split('‸')
  const text = marked.replaceAll('‸', '')
  const note = {
    doc: { id: 'note', path: 'note.md', text },
    entries: [],
    source: false,
    revealMarkup: false,
    ...props,
  } as unknown as EditorProps
  return EditorState.create({
    doc: text,
    selection: { anchor: before.length, head: before.length + (after === undefined ? 0 : middle.length) },
    extensions: [history(), typedSymbols, editingRules, preview(() => note), markdownSupport],
  })
}

// The text of the note with its caret or selection marked in the same way.
export function show(state: EditorState) {
  const { from, to } = state.selection.main
  const selected = from === to ? '' : state.sliceDoc(from, to) + '‸'
  return state.sliceDoc(0, from) + '‸' + selected + state.sliceDoc(to)
}

export const apply = (state: EditorState, spec: TransactionSpec) => state.update(spec).state

// Types or pastes the text over the selection.
export const type = (state: EditorState, text: string, userEvent = 'input.type') =>
  apply(state, { ...state.replaceSelection(text), userEvent })

/** Types one key at a time, and turns finished symbols into formatting as the editor does. */
export function write(state: EditorState, keys: string) {
  for (const key of keys) {
    const typed = state.update({ ...state.replaceSelection(key), userEvent: 'input.type' })
    state = withFormatting([typed]).at(-1)!.state
  }
  return state
}

// Backspace, or Delete, the way the browser reports it.
function remove(state: EditorState, by: -1 | 1) {
  const { from, to, empty } = state.selection.main
  if (!empty) return type(state, '', 'delete.selection')
  return apply(state, {
    changes: { from: by < 0 ? from - 1 : from, to: by < 0 ? to : to + 1 },
    userEvent: by < 0 ? 'delete.backward' : 'delete.forward',
  })
}
export const backspace = (state: EditorState) => remove(state, -1)
export const del = (state: EditorState) => remove(state, 1)
