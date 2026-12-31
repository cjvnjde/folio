import { EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import type { EditorProps } from '../types'
import { blankKeys, confirmBlank, emptyPage, filling, fillTitle, focusBlank, templateEdit } from './blanks'
import { buffer, BufferText } from '../text/buffer'
import { markdownSupport } from '../../markdown/grammar'

const now = new Date(2026, 11, 22)
const create = (doc: string, at = 0) =>
  EditorState.create({
    doc,
    selection: { anchor: at },
    extensions: [markdownSupport, filling, buffer.init(() => new BufferText(doc))],
  })

// The text with what is selected between "‹" and "›".
function shown(state: EditorState) {
  const { from, to } = state.selection.main
  return `${state.sliceDoc(0, from)}‹${state.sliceDoc(from, to)}›${state.sliceDoc(to)}`
}

// Adds a template in place of "/t" in the text.
function add(doc: string, template: string, title = '') {
  const state = create(doc)
  const from = state.doc.toString().indexOf('/t')
  const typed = from < 0 ? { from: state.doc.length, to: state.doc.length } : { from, to: from + 2 }
  return state.update(templateEdit(state, template, { title, now }, typed)).state
}

function editor(state: EditorState) {
  const view = {
    get state() {
      return state
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state
    },
    focus() {},
  } as unknown as EditorView
  return view
}

describe('adding a template', () => {
  it('does not cut a callout in two', () => {
    expect(add('> [!TIP]\n> a\n> /t\n> b\n\nend', '# Title').sliceDoc()).toBe(
      '> [!TIP]\n> a\n> b\n\n# Title\n\nend',
    )
    expect(add('> [!TIP]\n> a /t\n> b', '# Title').sliceDoc()).toBe('> [!TIP]\n> a \n> b\n\n# Title')
  })

  const template = '---\ntags: [trip]\n---\n\nTo **{{Where?}}** on {{date}}\n\n- {{Idea}}\n'

  it('fills an empty page', () => {
    expect(shown(add('', template))).toBe(
      '---\ntags: [trip]\n---\n\nTo **‹{{Where?}}›** on 2026-12-22\n\n- {{Idea}}\n',
    )
    expect(shown(add('/t', template))).toBe(shown(add('', template)))
    expect(shown(add('', 'Just text\n'))).toBe('Just text‹›\n')
  })

  it('keeps the properties of an empty page', () => {
    expect(shown(add('---\ntags: [x]\n---\n\n/t', template))).toBe(
      '---\ntags: ["x","trip"]\n---\n\nTo **‹{{Where?}}›** on 2026-12-22\n\n- {{Idea}}\n',
    )
  })

  it('adds blocks on lines of their own', () => {
    const body = 'To **‹{{Where?}}›** on 2026-12-22\n\n- {{Idea}}'
    const header = '---\ntags: [trip]\n---\n\n'
    expect(shown(add('One\n/t\nTwo', template))).toBe(`${header}One\n\n${body}\n\nTwo`)
    expect(shown(add('One\n\n- /t', template))).toBe(`${header}One\n\n${body}`)
    expect(shown(add('One /t\n\nTwo', template))).toBe(`${header}One \n\n${body}\n\nTwo`)
    expect(shown(add('One /t two\nTwo', template))).toBe(`${header}One  two\n\n${body}\n\nTwo`)
    expect(shown(add('/t\nTwo', template))).toBe(`${header}${body}\n\nTwo`)
  })

  it('adds a single line where the caret is', () => {
    expect(shown(add('Hi /t there', 'dear {{Name}}\n'))).toBe('Hi dear ‹{{Name}}› there')
    expect(shown(add('- /t', 'dear {{Name}}'))).toBe('- dear ‹{{Name}}›')
    expect(shown(add('Hi /t', '# {{Name}}'))).toBe('Hi \n\n# ‹{{Name}}›')
  })

  it('keeps it apart from the word before', () => {
    expect(shown(add('Hi', 'dear {{Name}}'))).toBe('Hi dear ‹{{Name}}›')
    expect(shown(add('Hi ', 'dear {{Name}}'))).toBe('Hi dear ‹{{Name}}›')
  })

  it('leaves code alone when it looks for a blank', () => {
    expect(shown(add('', '`{{a}}`\n\n```\n{{b}}\n```\n\n{{c}} {{ }} {{d\n}}'))).toBe(
      '`{{a}}`\n\n```\n{{b}}\n```\n\n‹{{c}}› {{ }} {{d\n}}',
    )
  })

  it('writes the line breaks of the note', () => {
    const state = add('One\r\n\r\n/t', 'a\n\nb\r\n\r\nc')
    expect(state.field(buffer).text).toBe('One\r\n\r\na\r\n\r\nb\r\n\r\nc')
  })
})

describe('filling in blanks', () => {
  const props = { source: false, doc: { path: 'Trips/A.md' } } as EditorProps
  const { run, shift } = blankKeys(() => false)
  const type = (view: EditorView, text: string) =>
    view.dispatch({ ...view.state.replaceSelection(text), userEvent: 'input.type' })

  it('goes through them with Tab, also after some were skipped', () => {
    const view = editor(create('{{a}} and {{b}}\n\n| {{t}} |\n| --- |\n\n- {{c}}'))
    expect(run(view)).toBe(false)
    expect(focusBlank(view, false)).toBe(true)
    type(view, 'A')
    type(view, ' 🌞')
    expect(run(view)).toBe(true)
    expect(shown(view.state)).toBe('A 🌞 and ‹{{b}}›\n\n| {{t}} |\n| --- |\n\n- {{c}}')
    run(view)
    shift(view)
    expect(shown(view.state)).toContain('‹{{b}}›')
    run(view)
    type(view, 'C')
    run(view)
    expect(shown(view.state)).toContain('‹{{b}}›')
    type(view, 'B')
    expect(run(view)).toBe(true)
    expect(shown(view.state)).toBe('A 🌞 and B‹›\n\n| {{t}} |\n| --- |\n\n- C')
    // Tab is Tab again.
    expect(run(view)).toBe(false)
  })

  it('confirms one that was filled in while others are left', () => {
    const view = editor(create('{{a}} and {{b}}'))
    expect(confirmBlank(view)).toBe(false)
    focusBlank(view, true)
    // Nothing was written, so the blank can be sent as it is.
    expect(confirmBlank(view)).toBe(false)
    type(view, 'A')
    expect(confirmBlank(view)).toBe(true)
    expect(shown(view.state)).toBe('A and ‹{{b}}›')
    type(view, 'B')
    expect(confirmBlank(view)).toBe(false)
  })

  it('stops when the caret goes elsewhere or starts a new line', () => {
    const view = editor(create('- {{a}}\n- {{b}}'))
    focusBlank(view, false)
    type(view, 'One')
    type(view, '\n- ')
    expect(run(view)).toBe(false)
    focusBlank(view, false)
    view.dispatch({ selection: { anchor: 0 } })
    expect(run(view)).toBe(false)
  })

  it('writes a title that comes later, but not into a template, skill or automation', () => {
    const view = editor(create('# {{title}}\n\n`{{title}}` {{ Title }} {{x}}'))
    fillTitle(view, 'Porto', { doc: { path: 'Templates/A.md' } } as EditorProps)
    fillTitle(view, 'Porto', { doc: { path: 'Skills/A.md' } } as EditorProps)
    fillTitle(view, 'Porto', { doc: { path: 'Automations/A.md' } } as EditorProps)
    expect(view.state.doc.toString()).toContain('# {{title}}')
    fillTitle(view, 'Porto', props)
    expect(view.state.doc.toString()).toBe('# Porto\n\n`{{title}}` Porto {{x}}')
  })
})

it('knows an empty page', () => {
  expect(['', ' \n\n', '---\na: 1\n---', '---\na: 1\n---\n\n'].every(emptyPage)).toBe(true)
  expect(['a', '---', 'Text\n---', '---\na: 1\n---\nText'].some(emptyPage)).toBe(false)
})
