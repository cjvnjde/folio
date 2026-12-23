import { insertNewlineAndIndent } from '@codemirror/commands'
import { EditorState, type Transaction } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import type { Entry } from '../api'
import type { EditorProps, Format } from './types'
import { continueMarkdown } from './enter'
import { currentBlock, formatKeys, formatSelection } from './format'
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

// A "‸" in the text marks the caret.
function at(marked: string) {
  return editor(marked.replace('‸', ''), marked.indexOf('‸'))
}
function show(state: EditorState) {
  const { head } = state.selection.main
  return state.sliceDoc(0, head) + '‸' + state.sliceDoc(head)
}
function type(state: EditorState, text: string) {
  for (const ch of text)
    state = state.update({ ...state.replaceSelection(ch), userEvent: 'input.type' }).state
  return state
}
function enter(state: EditorState) {
  const dispatch = (tr: Transaction) => (state = tr.state)
  if (!continueMarkdown({ state, dispatch })) insertNewlineAndIndent({ state, dispatch })
  return state
}

describe('a new line in formatted text', () => {
  it('ends a bold list item where its bold text ends', () => {
    let state = editor('')
    state = state.update(formatSelection(state, 'bullet')).state
    state = state.update(formatSelection(state, 'bold')).state
    state = type(enter(type(state, 'one')), 'two')
    expect(state.sliceDoc()).toBe('- **one**\n- two')
  })

  it.each([
    ['- a **b‸** c', '- a **b**\n- ‸c'],
    ['- a **‸b** c', '- a \n- ‸**b** c'],
    ['- ***b‸***', '- ***b***\n- ‸'],
    ['> a ~~b‸~~', '> a ~~b~~\n> ‸'],
    ['1. a `b‸`\n2. c', '1. a `b`\n2. ‸\n3. c'],
    ['- [ ] [b‸](u)', '- [ ] [b](u)\n- [ ] ‸'],
    ['# a **b‸**', '# a **b**\n‸'],
    ['a **b‸** c', 'a **b**\n‸c'],
    ['a **‸b** c', 'a \n‸**b** c'],
  ])('goes outside the format at its edge in %s', (before, after) => {
    expect(show(enter(at(before)))).toBe(after)
  })

  it.each([
    ['- a **one ‸two** b', '- a **one**\n- **‸two** b'],
    ['- **one‸ two**', '- **one**\n- **‸two**'],
    ['1. ***o‸ne***\n2. two', '1. ***o***\n2. ***‸ne***\n3. two'],
    ['> <u>a **b‸c** d</u>', '> <u>a **b**</u>\n> <u>**‸c** d</u>'],
    ['- [on‸e](u)', '- [on](u)\n- [‸e](u)'],
    ['## a ~~b‸c~~', '## a ~~b~~\n~~‸c~~'],
  ])('ends the format and starts it again in the middle of %s', (before, after) => {
    expect(show(enter(at(before)))).toBe(after)
  })
})

describe('a space at the start of formatted text', () => {
  it.each([
    ['a **‸bold** b', 'a  **‸bold** b'],
    ['***‸b***', ' ***‸b***'],
    ['a ~~‸b~~', 'a  ~~‸b~~'],
    ['a [‸b](u)', 'a  [‸b](u)'],
  ])('goes before the hidden marks of %s, which would no longer be marks', (before, after) => {
    expect(show(type(at(before), ' '))).toBe(after)
  })

  it('leaves the next words in the format', () => {
    expect(type(at('a **‸bold**'), ' x').sliceDoc()).toBe('a  **xbold**')
  })
})

describe('block formats over several lines', () => {
  const all = (text: string) => editor(text, 0, text.length)
  const format = (text: string, kind: Format) => {
    const state = all(text)
    return state.update(formatSelection(state, kind)).state.sliceDoc()
  }

  it('leave the blank lines between them alone', () => {
    expect(format('one\n\ntwo\n\nthree', 'bullet')).toBe('- one\n\n- two\n\n- three')
    expect(format('one\n\ntwo\n\nthree', 'number')).toBe('1. one\n\n2. two\n\n3. three')
    expect(format('- one\n\n- two', 'bullet')).toBe('one\n\ntwo')
    expect(currentBlock(all('# one\n\n# two'))).toBe('h1')
  })
  it('quote the blank lines too, which would end the quote', () => {
    expect(format('one\n\ntwo', 'quote')).toBe('> one\n> \n> two')
    expect(format('> one\n>\n> two', 'quote')).toBe('one\n\ntwo')
    expect(currentBlock(all('> one\n>\n> two'))).toBe('quote')
  })
  it('start a list on an empty line', () => {
    expect(format('', 'bullet')).toBe('- ')
    expect(format('\n', 'number')).toBe('1. \n')
  })
})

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
