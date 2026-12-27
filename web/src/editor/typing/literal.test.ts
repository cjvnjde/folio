import { describe, expect, it } from 'vitest'
import { EditorState } from '@codemirror/state'
import { Decoration } from '@codemirror/view'
import { formatting } from '../text/presentation'
import { lazyLine, separateBlocks } from './edges'
import { literalTyping } from './literal'
import { markdownSupport } from '../../markdown/grammar'

const live = formatting.of({
  hidden: Decoration.none,
  links: [],
  focused: true,
  open: () => {},
})

function create(doc: string, at = doc.length, preview = true) {
  return EditorState.create({
    doc,
    selection: { anchor: at },
    extensions: [markdownSupport, literalTyping, separateBlocks, preview ? live : []],
  })
}

// Type one character at a time at the caret, as the browser does.
function type(state: EditorState, text: string) {
  for (const ch of text) {
    const { head } = state.selection.main
    state = state.update({
      changes: { from: head, insert: ch },
      selection: { anchor: head + 1 },
      userEvent: 'input.type',
    }).state
  }
  return state
}

function backspace(state: EditorState) {
  const { head } = state.selection.main
  return state.update({ changes: { from: head - 1, to: head }, userEvent: 'delete.backward' }).state
}

describe('typing in Live Preview', () => {
  it('keeps typed Markdown markers as visible characters', () => {
    const lines = ['# hello', '- dash', '1. one', '> quote', '- [ ] task', '[ ] task', '***']
    expect(lines.map((line) => type(create(''), line).doc.toString())).toEqual([
      '\\# hello',
      '\\- dash',
      '1\\. one',
      '\\> quote',
      '\\- [ ] task',
      '\\[ ] task',
      '\\***',
    ])
  })

  it('keeps typed HTML and comments visible', () => {
    const lines = ['<name> is here', '<div', '</div>', '<!DOCTYPE html>', '<!-- x -->', 'a %%x%% b', '%%%x%%']
    expect(lines.map((line) => type(create(''), line).doc.toString())).toEqual([
      '\\<name> is here',
      '\\<div',
      '\\</div>',
      '\\<!DOCTYPE html>',
      '\\<!-- x -->',
      'a \\%\\%x%% b',
      '\\%\\%%x%%',
    ])
    expect(type(create(''), 'a <b> c < d').doc.toString()).toBe('a <b> c < d')
  })

  it('escapes both halves of typed emphasis, code and strikethrough', () => {
    expect(type(create(''), 'a *b* **c** `d` ~~e~~').doc.toString()).toBe(
      'a \\*b\\* \\*\\*c\\*\\* \\`d\\` \\~\\~e\\~\\~',
    )
  })

  it('leaves ordinary punctuation, words and code alone', () => {
    expect(type(create(''), 'snake_case_name, 2024. done - ok').doc.toString()).toBe(
      'snake_case_name, 2024. done - ok',
    )
    expect(type(create('```\n\n```', 4), '# not a heading').doc.toString()).toBe('```\n# not a heading\n```')
  })

  it('escapes a marker that a later space completes', () => {
    const state = type(create('#hello', 1), ' ')
    expect(state.doc.toString()).toBe('\\# hello')
    expect(state.selection.main.head).toBe(3)
  })

  it('leaves a hash alone while it can become a tag', () => {
    expect(type(create(''), '#trip #7 {{#a}}').doc.toString()).toBe('#trip #7 {{#a}}')
    expect(type(create('Text\n', 5), '#').doc.toString()).toBe('Text\n#')
    expect(type(create(''), '## b').doc.toString()).toBe('\\## b')
  })

  it('keeps the marks around it when one of their characters is typed', () => {
    expect(type(create('**bold**', 6), '*').doc.toString()).toBe('**bold\\***')
    expect(type(create('==mark== `code`', 6), '=').doc.toString()).toBe('==mark\\=== `code`')
    expect(type(create('~~gone~~', 2), '~').doc.toString()).toBe('\\~~~gone~~')
    expect(type(create('**bold**', 5), '* ').doc.toString()).toBe('**bol\\* d**')
    expect(type(create('*it*', 0), '*a').doc.toString()).toBe('\\*a*it*')
    expect(type(create('`code`'), '`').doc.toString()).toBe('`code`\\`')
    expect(type(create('a [link](x.md)', 7), ' [1]').doc.toString()).toBe('a [link \\[1\\]](x.md)')
    expect(type(create('a [**b c**](x.md)', 6), ']').doc.toString()).toBe('a [**b\\] c**](x.md)')
    expect(type(create('a [link](x.md)', 1), ' [1]').doc.toString()).toBe('a [1] [link](x.md)')
  })

  it('removes the hidden backslash with the character it escapes', () => {
    expect(backspace(type(create(''), '#')).doc.toString()).toBe('')
  })

  it('keeps Markdown in Source mode', () => {
    expect(type(create('', 0, false), '# hello *a*').doc.toString()).toBe('# hello *a*')
  })

  it('starts a new paragraph instead of joining the list item above', () => {
    const doc = '- item\n  ![[photo.png]]\n'
    expect(lazyLine(create(doc), create(doc).doc.line(3))).toBe(true)
    const state = type(create(doc), 'te')
    expect(state.doc.toString()).toBe(doc + '\nte')
    expect(state.selection.main.head).toBe(state.doc.length)
    expect(type(create('Plain\n'), 'te').doc.toString()).toBe('Plain\nte')
  })

  it('keeps a typed marker below a paragraph as text', () => {
    for (const marker of ['*', '+', '-'])
      expect(type(create('a\n'), marker + ' b').doc.toString()).toBe(`a\n\\${marker} b`)
    expect(type(create('a\n'), '1. b').doc.toString()).toBe('a\n1\\. b')
  })

  it('keeps a typed marker apart from the block above and below it', () => {
    for (const [typed, written] of [
      ['#tag', '#tag'],
      ['- a', '\\- a'],
      ['* a', '\\* a'],
      ['> a', '\\> a'],
    ]) {
      expect(type(create('a\n\n---', 2), typed).doc.toString()).toBe(`a\n${written}\n\n---`)
      const table = '| a |\n| - |\n| b |\n'
      expect(type(create(table), typed).doc.toString()).toBe(`${table}\n${written}`)
      expect(type(create('- a\n'), typed).doc.toString()).toBe(`- a\n\n${written}`)
    }
  })
})
