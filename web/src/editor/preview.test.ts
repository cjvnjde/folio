import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { markdownSupport } from '../markdown/grammar'
import { preview } from './preview'
import type { EditorProps } from './types'

function editor(text: string, props: Partial<EditorProps> = {}) {
  const all = { doc: { id: 'note', path: 'a.md', text }, entries: [], source: false, ...props } as EditorProps
  return EditorState.create({
    doc: text,
    selection: { anchor: text.length },
    extensions: [preview(() => all), markdownSupport],
  })
}

// The text that the caret passes over in one step.
function atoms(state: EditorState) {
  const found: string[] = []
  for (const ranges of state.facet(EditorView.atomicRanges))
    ranges({ state } as EditorView).between(0, state.doc.length, (from, to) => {
      found.push(state.sliceDoc(from, to))
    })
  return found
}

describe('an escaped character', () => {
  it('keeps the caret from going between its hidden backslash and the character', () => {
    expect(atoms(editor('a \\# b'))).toContain('\\#')
    expect(atoms(editor('a \\# b', { revealMarkup: true }))).toEqual([])
  })
})
