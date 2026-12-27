import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { markdownSupport } from '../../markdown/grammar'
import { preview } from './preview'
import type { EditorProps } from '../types'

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

describe('brackets without a link', () => {
  it('leave the style of their words', () => {
    expect(atoms(editor('[a **b** ==c==].'))).toEqual(['**', '**', '==', '=='])
  })
})

describe('a link', () => {
  const target = (text: string) => {
    const targets: string[] = []
    for (const source of editor(text).facet(EditorView.decorations))
      if (typeof source !== 'function')
        source.between(0, text.length, (_from, _to, { spec }) => {
          const to = spec.attributes?.['data-folio-link']
          if (to) targets.push(to)
        })
    return targets
  }
  it('leads where Markdown says, without what only its syntax needs', () => {
    expect(target('[a](https://example.org/?a=1&amp;b=2).')).toEqual(['https://example.org/?a=1&b=2'])
    expect(target('[a](my\\_note.md).')).toEqual(['my_note.md'])
    expect(target('[a](<b (1).md>).')).toEqual(['b (1).md'])
    expect(target('[[Note\\|name]].')).toEqual(['Note'])
  })
  it('leads to its address also when its text is one', () => {
    expect(target('[www.a.org](https://b.org).')).toEqual(['https://b.org'])
    expect(target('[me@a.org](Me.md).')).toEqual(['Me.md'])
    expect(target('[**www.a.org**](b.md).')).toEqual(['b.md'])
    expect(target('[www.a.org][1].\n\n[1]: b.md\n')).toEqual(['b.md'])
    expect(target('[www.a.org].')).toEqual(['https://www.a.org'])
  })
  it('can be all of the text of a footnote', () => {
    expect(target('A[^1]\n\n[^1]: [Paper](a.md)\n[^2]: [[Note]]\n')).toEqual(['a.md', 'Note'])
    expect(target('A[^1]\n\n[^1]: https://a.org\n')).toEqual(['https://a.org'])
  })
})
