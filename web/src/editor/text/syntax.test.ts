import { deleteMarkupBackward } from '@codemirror/lang-markdown'
import { syntaxTree } from '@codemirror/language'
import { EditorState, type StateCommand } from '@codemirror/state'
import { expect, it } from 'vitest'
import { markdownSupport } from '../../markdown/grammar'
import { continueMarkdown } from '../typing/enter'
import { parsedTo } from './syntax'

// Only the start of a note this long is parsed when it opens.
const above = '- some **bold** item\n'.repeat(1000)

function run(command: StateCommand, end: string) {
  const doc = above + end
  let state = EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [markdownSupport] })
  expect(syntaxTree(state).length).toBeLessThan(above.length)
  let updates = 0
  command({
    state,
    dispatch(tr) {
      expect(tr.startState).toBe(state)
      state = tr.state
      updates++
    },
  })
  return { state, updates, end: state.sliceDoc(above.length) }
}

it('continues a list below the part of a long note that is parsed', () => {
  expect(run(continueMarkdown, '- last').end).toBe('- last\n- ')
  expect(run(continueMarkdown, '- [x] last').end).toBe('- [x] last\n- [ ] ')
  expect(run(continueMarkdown, '- ').end).toBe('')
})

it('gives a command of CodeMirror the tree it needs', () => {
  expect(run((target) => deleteMarkupBackward(target), '- ').end).toBe('- ')
  const { state, end } = run(
    (target) => deleteMarkupBackward(parsedTo(target, target.state.doc.length)),
    '- ',
  )
  expect(end).not.toBe('- ')
  // What is parsed already needs no update.
  let updates = 0
  const target = {
    state,
    dispatch() {
      updates++
    },
  }
  expect(parsedTo(target, 10).state).toBe(state)
  expect(updates).toBe(0)
})
