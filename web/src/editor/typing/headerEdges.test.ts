import { insertNewlineAndIndent } from '@codemirror/commands'
import type { EditorState, StateCommand, Transaction } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { formatSelection } from './format'
import { belowHeader, selectText } from './headerEdges'
import { apply, backspace, editorState as editor, show, type as typeAt } from '../testing/testState'

const header = '---\ntitle: x\n---'

function run(state: EditorState, command: StateCommand) {
  command({ state, dispatch: (tr: Transaction) => (state = tr.state) })
  return state
}
const press = (text: string) => show(backspace(editor(text)))
const type = (text: string, added: string, userEvent = 'input.type') =>
  show(typeAt(editor(text), added, userEvent))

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
    expect(show(run(editor(`${header}‸`), insertNewlineAndIndent))).toBe(`${header}\n‸`)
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

describe('selecting everything', () => {
  const all = (text: string, props = {}) => run(editor(text, props), selectText)

  it('takes the text and leaves the properties', () => {
    expect(show(all(`${header}\n\nOne\n\nTw‸o`))).toBe(`${header}\n‸\nOne\n\nTwo‸`)
    const state = all(`${header}\nOne\n\nTw‸o`)
    expect(show(state)).toBe(`${header}\n‸One\n\nTwo‸`)
    expect(show(backspace(state))).toBe(`${header}\n‸`)
    expect(show(typeAt(state, 'x'))).toBe(`${header}\nx‸`)
  })

  it('leaves them too when the Markdown shows around the caret, or they are not a table', () => {
    expect(show(all(`${header}\nBo‸dy`, { revealMarkup: true }))).toBe(`${header}\n‸Body‸`)
    const broken = '---\nstatus: [broken\n---'
    expect(show(all(`${broken}\nBo‸dy`))).toBe(`${broken}\n‸Body‸`)
  })

  it('takes the whole file in Source, and in a note without properties', () => {
    expect(show(all(`${header}\nBo‸dy`, { source: true }))).toBe(`‸${header}\nBody‸`)
    expect(show(all('---\n\nBo‸dy'))).toBe('‸---\n\nBody‸')
  })

  it('selects nothing in a note that has only properties', () => {
    expect(show(all(`${header}\n‸`))).toBe(`${header}\n‸`)
    expect(show(all(`${header}‸`))).toBe(`${header}‸`)
  })
})
