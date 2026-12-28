import { history, undo } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { expect, it, vi } from 'vitest'
import { markdownSupport } from '../markdown/grammar'
import { filling } from './insert/blanks'
import { messageText } from './message'
import { backspace, editorState, show, write } from './testing/testState'
import { keepSymbols } from './typing/conversion'
import { continueBlock } from './typing/writingKeys'
import { formatting } from './text/presentation'

function message(text = '', revealMarkup = false) {
  const props = () => ({ doc: { id: 'chat', path: '' }, entries: [], revealMarkup, onLink: vi.fn() })
  return EditorState.create({
    doc: text,
    selection: { anchor: text.length },
    extensions: [history(), markdownSupport, filling, messageText(props)],
  })
}

/** Types these keys. A new line is one that Enter makes. */
function typed(state: EditorState, keys: string) {
  for (const key of keys) {
    if (key !== '\n') state = write(state, key)
    else if (!continueBlock({ state, dispatch: (tr) => (state = tr.state) }))
      state = state.update(state.replaceSelection('\n'), { userEvent: 'input' }).state
  }
  return state
}

/** The text without the Markdown that is hidden or drawn as something else. */
function seen(state: EditorState) {
  let text = '',
    at = 0
  state.facet(formatting)!.hidden.between(0, state.doc.length, (from, to) => {
    text += state.sliceDoc(at, from)
    at = Math.max(at, to)
  })
  return text + state.sliceDoc(at)
}

it('shows a mark below a line of text until it is a list', () => {
  let state = typed(message(), 'Buy these:\n-')
  expect(seen(state)).toBe('Buy these:\n-')
  state = typed(state, ' milk\nbread\n\nThanks')
  expect(state.doc.toString()).toBe('Buy these:\n\n- milk\n- bread\n\nThanks')
  expect(seen(state)).toBe('Buy these:\n\nmilk\nbread\n\nThanks')
})

it('formats what is typed as a note does', () => {
  const all = [
    '# Title\ntext',
    '1. one\ntwo',
    '[] task\nnext',
    '> quote\nmore',
    '**bold** *italic* ~~gone~~ ==marked== `code` a -> b',
    'See:\n```python\ncode\n```after',
    'a\n---',
    '2 * 3 * 4 and __init__',
  ]
  for (const keys of all) {
    const [one, other] = [message(), editorState('‸')].map((state) => typed(state, keys))
    expect(show(one)).toBe(show(other))
    expect(seen(one)).toBe(seen(other))
  }
})

it('brings plain symbols back with Backspace', () => {
  let state = typed(message(), '# ')
  expect(seen(state)).toBe('')
  keepSymbols({ state, dispatch: (tr) => (state = tr.state) })
  expect(seen(state)).toBe('# ')
})

it('takes back all formatting with undo, and keeps the text and its symbols', () => {
  const pairs = ['`word`', '**word**', '*word*', '~~word~~', '==word==']
  const lines = ['- ', '* ', '+ ', '1. ', '[] ', '# ', '## ', '###### ', '> ', '```', '---']
  const signs = ['->', '<-', '=>', '<=', '>=', '!=', '~=', '+-'].map((sign) => `a ${sign} `)
  for (const keys of [...pairs, ...lines, ...signs, 'Use `word`', '- one **word**', '> a `word`']) {
    const [one, other] = [message(), editorState('‸')].map((state) => {
      state = typed(state, keys)
      const formatted = seen(state)
      undo({ state, dispatch: (tr) => (state = tr.state) })
      return { formatted, plain: seen(state), text: show(state) }
    })
    expect(one).toEqual(other)
    expect(one.formatted).not.toBe(keys)
    expect(one.plain).toBe(keys.replace(/^(?:- |> )(?=.)/, ''))
  }
})

it('keeps what only a note draws as its Markdown', () => {
  const all = [
    '| a | b |\n| - | - |\n| 1 | 2 |',
    '![a](https://example.com/a.png)',
    '[[Note]] and ![[a.png]]',
    '<div>\n<b>a</b>\n</div>',
    'a %%b%% #tag',
    '> [!NOTE] a\nb',
  ]
  for (const keys of all) {
    const state = typed(message(), keys)
    const text = keys.replace('\nb', '\n> b')
    expect(state.doc.toString()).toBe(text)
    expect(seen(state)).toBe(text.replaceAll('> ', ''))
  }
  const table = typed(message(), '| a |\n| - |\n| **1** |')
  expect(table.doc.toString()).toBe('| a |\n| - |\n| **1** |')
  expect(seen(table)).toBe('| a |\n| - |\n| 1 |')
  const diagram = '```mermaid\nflowchart LR\n```\n'
  expect(seen(message(diagram))).toBe('\nflowchart LR\n\n')
})

it('leaves an equation as it is typed, without a step of its own', () => {
  let state = typed(message(), 'so $a*b*c$')
  expect(state.doc.toString()).toBe('so $a*b*c$')
  expect(seen(state)).toBe('so $a*b*c$')
  expect(keepSymbols({ state, dispatch: vi.fn() })).toBe(false)
  expect(backspace(state).doc.toString().replaceAll('\\', '')).toBe('so $a*b*c')
  undo({ state, dispatch: (tr) => (state = tr.state) })
  expect(state.doc.toString()).toBe('')
})

it('shows Markdown around the cursor when notes do', () => {
  const state = message('**bold**', true)
  expect(state.facet(formatting)).toBeNull()
  expect(typed(state, '\n- a').doc.toString()).toBe('**bold**\n- a')
})
