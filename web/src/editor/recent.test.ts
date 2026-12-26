import { history, undo } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { EditorState, StateField, type Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { expect, it } from 'vitest'
import { buffer, BufferText } from './text/buffer'
import { markdownSupport } from '../markdown/grammar'
import { RecentEditors } from './recent'

function view(text: string, extensions: Extension = []) {
  const state = EditorState.create({
    doc: text,
    extensions: [buffer.init(() => new BufferText(text)), history(), markdownSupport, extensions],
  })
  return {
    state,
    viewport: { from: 0, to: state.doc.length },
    scroll: EditorView.scrollIntoView(0),
  }
}

it('restores parsed Markdown, caret and undo with new view extensions', () => {
  const recent = new RecentEditors()
  const text = '# Trip\r\n\r\nLake 🗺️\n'
  const session = StateField.define({ create: () => 'old', update: (value) => value })
  const previous = view(text, session)
  previous.state = previous.state.update({
    changes: { from: 2, insert: 'My ' },
    selection: { anchor: 5 },
  }).state
  const tree = syntaxTree(previous.state)
  recent.remember('trip', previous)
  const cached = recent.take('trip', previous.state.field(buffer).text)!
  let state = cached.restore([buffer, history(), markdownSupport, session.init(() => 'new')])
  expect(syntaxTree(state)).toBe(tree)
  expect(state.field(session)).toBe('new')
  expect(state.selection.main.head).toBe(5)
  expect(
    undo({
      state,
      dispatch: (tr) => {
        state = tr.state
      },
    }),
  ).toBe(true)
  expect(state.field(buffer).text).toBe(text)
  expect(recent.take('trip', text)).toBeUndefined()
})

it('rejects a changed body even if only line endings changed', () => {
  const recent = new RecentEditors()
  recent.remember('a', view('a\r\nb'))
  expect(recent.take('a', 'a\nb')).toBeUndefined()
  expect(recent.take('a', 'a\r\nb')).toBeUndefined()
})

it('keeps only a bounded set of recently visited notes per workspace', () => {
  const recent = new RecentEditors()
  for (let i = 0; i < 8; i++) recent.remember(String(i), view('same'))
  expect(recent.take('0', 'same')).toBeUndefined()
  expect(new RecentEditors().take('7', 'same')).toBeUndefined()
  expect(recent.take('7', 'same')).toBeDefined()
})
