import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import type { Entry } from '../api'
import type { EditorProps } from './types'
import { formatKeys, formatSelection } from './format'
import { formatting } from './presentation'
import { markdownSupport } from '../markdown/grammar'
import { preview } from './preview'
import { revealBlock } from './reveal'

function editor(text: string, anchor = 0, head = anchor) {
  const props = {
    doc: { id: 'note', text },
    entries: [] as Entry[],
    source: false,
    revealMarkup: false,
  } as EditorProps
  return EditorState.create({
    doc: text,
    selection: { anchor, head },
    extensions: [formatKeys, preview(() => props), markdownSupport],
  })
}

function visible(state: EditorState) {
  let pos = 0,
    result = ''
  state.facet(formatting)!.hidden.between(0, state.doc.length, (from, to) => {
    result += state.sliceDoc(pos, from)
    pos = to
  })
  return result + state.sliceDoc(pos)
}

describe('formatted editing', () => {
  it('keeps task, heading, emphasis and link syntax concealed across a selection', () => {
    const text = '# Title\n\n- [ ] **write** [here](https://example.org)'
    const state = editor(text, 0, text.length)
    expect(visible(state)).toBe('Title\n\nwrite here')
  })

  it('defers an empty style until typing and continues across spaces without exposing asterisks', () => {
    let state = editor('')
    state = state.update(formatSelection(state, 'bold')).state
    expect(state.sliceDoc()).toBe('')
    for (const ch of 'one two') {
      state = state.update(state.replaceSelection(ch), { userEvent: 'input.type' }).state
      expect(visible(state)).not.toContain('*')
    }
    state = state.update(formatSelection(state, 'bold')).state
    state = state.update(state.replaceSelection('!'), { userEvent: 'input.type' }).state
    expect(state.sliceDoc()).toBe('**one two**!')
  })

  it('toggles off only the selected words of a formatted run', () => {
    const state = editor('**one two three**', 6, 9)
    const plain = state.update(formatSelection(state, 'bold')).state
    expect(plain.sliceDoc()).toBe('**one** two **three**')
    expect(plain.sliceDoc(plain.selection.main.from, plain.selection.main.to)).toBe('two')
  })

  it('backspaces over a whole grapheme at the far side of an invisible link destination', () => {
    const text = '[see e\u0301](https://example.org)'
    const state = editor(text, text.length)
    const edited = state.update({
      changes: { from: text.indexOf(']'), to: text.length },
      userEvent: 'delete.backward',
    }).state
    expect(edited.sliceDoc()).toBe('[see](https://example.org) ')
    expect(visible(edited)).toBe('see ')
  })

  it.each([
    ['**word**', 2, 6, ''],
    ['***word***', 3, 7, ''],
    ['**one two**', 6, 9, '**one** '],
    ['**one two**', 2, 5, ' **two**'],
    ['**bold** and [link](url)', 4, 16, '**bo**[nk](url)'],
  ] as const)('preserves valid wrappers after deleting part of %s', (text, anchor, head, expected) => {
    const state = editor(text, anchor, head)
    const edited = state.update(state.replaceSelection(''), { userEvent: 'delete.selection' }).state
    expect(edited.sliceDoc()).toBe(expected)
  })

  it('keeps a selected diagram collapsed until explicitly opened, maps its source, and closes on exit', () => {
    const text = 'Intro\n```mermaid\ngraph TD\nA-->B\n```\nEnd'
    let state = editor(text, 0, text.length)
    expect(visible(state)).toBe('Intro\n\nEnd')
    const anchor = text.indexOf('A-->')
    state = state.update({ selection: { anchor }, effects: revealBlock.of(anchor) }).state
    expect(visible(state)).toContain('graph TD\nA-->B')
    state = state.update({ changes: { from: 0, insert: 'New paragraph\n' } }).state
    expect(visible(state)).toContain('graph TD\nA-->B')
    state = state.update({ selection: { anchor: 0 }, userEvent: 'select.pointer' }).state
    expect(visible(state)).toBe('New paragraph\nIntro\n\nEnd')
  })
})
