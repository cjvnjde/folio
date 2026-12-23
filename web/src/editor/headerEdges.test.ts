import { insertNewlineAndIndent } from '@codemirror/commands'
import { EditorState, type Transaction, type TransactionSpec } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import type { Entry } from '../api'
import { markdownSupport } from '../markdown/grammar'
import { blockEdges, separateBlocks } from './edges'
import { formatKeys, formatSelection } from './format'
import { belowHeader, headerEdges } from './headerEdges'
import { besideBlocks } from './input'
import { literalTyping } from './literal'
import { preview } from './preview'
import type { EditorProps } from './types'

const header = '---\ntitle: x\n---'

// A "‸" in the text marks the caret, two mark a selection.
function editor(marked: string) {
  const text = marked.replaceAll('‸', '')
  const anchor = marked.indexOf('‸')
  const head = marked.lastIndexOf('‸')
  const props = {
    doc: { id: 'note', path: 'a.md', text },
    entries: [] as Entry[],
    source: false,
  } as EditorProps
  return EditorState.create({
    doc: text,
    selection: { anchor, head: head === anchor ? head : head - 1 },
    extensions: [
      literalTyping,
      separateBlocks,
      formatKeys,
      besideBlocks,
      blockEdges,
      headerEdges,
      preview(() => props),
      markdownSupport,
    ],
  })
}
function show(state: EditorState) {
  const { head } = state.selection.main
  return state.sliceDoc(0, head) + '‸' + state.sliceDoc(head)
}
const apply = (state: EditorState, spec: TransactionSpec) => state.update(spec).state
function press(marked: string, forward = false) {
  const state = editor(marked),
    { from, to, empty } = state.selection.main
  const range = !empty ? { from, to } : forward ? { from, to: to + 1 } : { from: from - 1, to }
  return show(
    apply(state, {
      changes: range,
      userEvent: `delete.${empty ? (forward ? 'forward' : 'backward') : 'selection'}`,
    }),
  )
}
function type(marked: string, text: string, userEvent = 'input.type') {
  const state = editor(marked)
  return show(apply(state, { ...state.replaceSelection(text), userEvent }))
}

describe('the lines around the property table', () => {
  it('stay apart when Backspace is pressed at the start of the text', () => {
    expect(press(`${header}\n‸Body`)).toBe(`${header}\n‸Body`)
    expect(press(`${header}\n‸`)).toBe(`${header}\n‸`)
    expect(press(`${header}\n‸\nBody`)).toBe(`${header}‸\nBody`)
  })

  it('keep a header that Backspace would delete as one hidden block', () => {
    const state = editor(`${header}‸`)
    const spec = { changes: { from: 0, to: header.length }, userEvent: 'delete.backward' }
    expect(show(apply(state, spec))).toBe(`${header}‸`)
  })

  it('take typed, pasted and dropped text below the table', () => {
    expect(type(`‸${header}\nBody`, 'x')).toBe(`${header}\nx‸Body`)
    expect(type(`${header}‸\nBody`, 'x')).toBe(`${header}\nx‸Body`)
    expect(type(`‸${header}\nBody`, 'one\ntwo', 'input.paste')).toBe(`${header}\none\ntwo‸Body`)
    expect(type(`‸${header}\nBody`, '[[Note]]', 'input.drop')).toBe(`${header}\n[[Note]]‸Body`)
  })

  it('make a line for the text of a note that ends with its header', () => {
    expect(type(`${header}‸`, 'x')).toBe(`${header}\nx‸`)
    expect(type(`‸${header}`, 'x')).toBe(`${header}\nx‸`)
    let state = editor(`${header}‸`)
    insertNewlineAndIndent({ state, dispatch: (tr: Transaction) => (state = tr.state) })
    expect(show(state)).toBe(`${header}\n‸`)
  })

  it('take a heading that was meant for the first line of text', () => {
    const state = editor(`‸${header}\nBody`)
    expect(apply(state, formatSelection(state, 'h1')).sliceDoc()).toBe(`${header}\n# Body`)
  })

  it('stay in order when the first line is moved up', () => {
    const text = `${header}\nBody`
    const state = editor(`${text}‸`)
    const from = text.lastIndexOf('---')
    const moved = apply(state, {
      changes: [
        { from, to: from + 4 },
        { from: text.length, insert: '\n---' },
      ],
      userEvent: 'move.line',
    })
    expect(moved.sliceDoc()).toBe(text)
  })

  it('go with the whole note, but not with part of it', () => {
    expect(press(`‸${header}\nBody‸`)).toBe('‸')
    expect(press(`${header}‸\nBo‸dy`)).toBe(`${header}\n‸dy`)
  })

  it('follow edits of the properties themselves', () => {
    const state = editor(`${header}\n‸Body`)
    const edited = apply(state, { changes: { from: 11, to: 12, insert: 'y' }, userEvent: 'input.properties' })
    expect(show(edited)).toBe('---\ntitle: y\n---\n‸Body')
  })

  it('can be edited as text where the header is not drawn as a table', () => {
    const state = editor('---\n[broken\n---\n‸Body')
    const { from } = state.selection.main
    expect(
      apply(state, { changes: { from: from - 1, to: from }, userEvent: 'delete.backward' }).sliceDoc(),
    ).toBe('---\n[broken\n---Body')
  })
})

describe('the caret at the property table', () => {
  it('belongs on the first line of text', () => {
    expect(belowHeader(editor(`‸${header}\nBody`))).toBe(header.length + 1)
    expect(belowHeader(editor(`${header}‸\nBody`))).toBe(header.length + 1)
    expect(belowHeader(editor(`${header}\nBo‸dy`))).toBeNull()
  })
  it('stays where it is without such a line, with a selection, or in plain text', () => {
    expect(belowHeader(editor(`${header}‸`))).toBeNull()
    expect(belowHeader(editor(`‸${header}\nBody‸`))).toBeNull()
    expect(belowHeader(editor('Bo‸dy'))).toBeNull()
  })
})
