import { describe, expect, it } from 'vitest'
import type { EditorState, TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { insertBlock } from './insert'
import { apply, editorState, show } from '../testing/testState'

describe('a new block', () => {
  function insert(text: string, kind: Parameters<typeof insertBlock>[1] = 'divider', props = {}) {
    let state: EditorState = editorState(text, props)
    const view = {
      get state() {
        return state
      },
      dispatch: (spec: TransactionSpec) => (state = apply(state, spec)),
      focus() {},
    } as unknown as EditorView
    insertBlock(view, kind)
    return show(state)
  }

  it('goes below the line with the caret, with blank lines around it', () => {
    expect(insert('on‸e\ntwo')).toBe('one\n\n---\n\n‸\ntwo')
    expect(insert('one\n\n‸')).toBe('one\n\n---\n\n‸')
  })
  it('goes below code and tables, also those in a list or a quote', () => {
    expect(insert('```\na‸\nb\n```')).toBe('```\na\nb\n```\n\n---\n\n‸')
    expect(insert('- one\n  ```\n  a‸\n  b\n  ```')).toBe('- one\n  ```\n  a\n  b\n  ```\n\n---\n\n‸')
    expect(insert('> ```\n> a‸\n> b\n> ```')).toBe('> ```\n> a\n> b\n> ```\n\n---\n\n‸')
  })
  it('starts in the title of a callout, or in its text where the Markdown shows', () => {
    expect(insert('one‸', 'callout')).toBe('one\n\n> [!NOTE]‸\n> \n\n')
    expect(insert('‸\n\ntwo', 'error')).toBe('> [!ERROR]‸\n> \n\n\ntwo')
    expect(insert('‸', 'tip', { source: true })).toBe('> [!TIP]\n> ‸\n\n')
  })
})
