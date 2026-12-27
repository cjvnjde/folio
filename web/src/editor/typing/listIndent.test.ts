import { EditorState, type StateCommand } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { indentItems, keepText, outdentItems } from './listIndent'
import { markdownSupport } from '../../markdown/grammar'
import { editorState } from '../testing/testState'

// A "‸" marks the caret, two of them a selection.
function run(command: StateCommand, marked: string) {
  const from = marked.indexOf('‸'),
    to = marked.lastIndexOf('‸')
  const doc = marked.replaceAll('‸', '')
  let state = EditorState.create({
    doc,
    selection: { anchor: from, head: to > from ? to - 1 : from },
    extensions: markdownSupport,
  })
  const handled = command({ state, dispatch: (tr) => (state = tr.state) })
  return handled ? state.doc.toString() : null
}

describe('Tab in a list', () => {
  it('nests a bullet under the item above it', () => {
    expect(run(indentItems, '- one\n- two‸\n- three')).toBe('- one\n  - two\n- three')
    expect(run(indentItems, '- [ ] one\n- [ ] two‸')).toBe('- [ ] one\n  - [ ] two')
  })

  it('lines a numbered item up with the text above it and renumbers', () => {
    expect(run(indentItems, '1. one\n2. two\n3. two-a‸\n4. three')).toBe(
      '1. one\n2. two\n   1. two-a\n3. three',
    )
    expect(run(indentItems, '1. one\n   1. a\n2. b‸\n3. c')).toBe('1. one\n   1. a\n   2. b\n2. c')
  })

  it('takes the rest of the item and its children along', () => {
    expect(run(indentItems, '- one\n- two‸\n  more\n  - child')).toBe('- one\n  - two\n    more\n    - child')
    expect(run(indentItems, '1. a\n‸2. b\n3. c‸\n4. d')).toBe('1. a\n   1. b\n   2. c\n2. d')
  })

  it('lines items up that are indented by tabs or by four spaces', () => {
    expect(run(indentItems, '- a\n\t- b\n\t- c‸')).toBe('- a\n\t- b\n\t  - c')
    expect(run(indentItems, '- a\n    - b\n    - c‸')).toBe('- a\n    - b\n      - c')
    expect(run(indentItems, '-\tone\n-\ttwo‸')).toBe('-\tone\n    -\ttwo')
    expect(run(indentItems, '1. a\n    1. b\n    2. c‸\n    3. d')).toBe(
      '1. a\n    1. b\n       1. c\n    2. d',
    )
  })

  it('leaves the first item where it is', () => {
    expect(run(indentItems, '- one‸\n- two')).toBe('- one\n- two')
  })

  it('stays inside a quote', () => {
    expect(run(indentItems, '> - one\n> - two‸')).toBe('> - one\n>   - two')
    expect(run(indentItems, '> - one\n> - two‸\n>\n> end')).toBe('> - one\n>   - two\n>\n> end')
  })

  it('is an ordinary Tab outside lists and in code', () => {
    expect(run(indentItems, 'text‸')).toBeNull()
    expect(run(indentItems, '- one\n  ```\n  code‸\n  ```')).toBeNull()
  })

  it.each([
    ['text‸', true],
    ['# head‸', true],
    ['> [!NOTE] T‸', true],
    ['‸---\ntitle: x\n---\n\ntext‸', true],
    ['‸text\n\n```\ncode\n```‸', true],
    ['```\nco‸de\n```', false],
    ['- one\n  ```\n  code‸\n  ```', false],
    ['    code‸', false],
  ])('does nothing in Live Preview to anything but code: %s', (marked, nothing) => {
    const state = editorState(marked)
    expect(keepText({ state, dispatch: () => {} })).toBe(nothing)
  })
})

describe('Shift-Tab in a list', () => {
  it('moves an item out and continues the numbers there', () => {
    expect(run(outdentItems, '1. one\n   1. a‸\n2. two')).toBe('1. one\n2. a\n3. two')
    expect(run(outdentItems, '- one\n  - two‸')).toBe('- one\n- two')
  })

  it('keeps the items after it as its children', () => {
    expect(run(outdentItems, '1. one\n   1. a\n   2. b‸\n   3. c')).toBe('1. one\n   1. a\n2. b\n   1. c')
  })

  it('moves items all the way out that are indented by tabs or by four spaces', () => {
    expect(run(outdentItems, '- a\n    - b‸')).toBe('- a\n- b')
    expect(run(outdentItems, '- a\n\t- b‸\n\t  more')).toBe('- a\n- b\n  more')
    expect(run(outdentItems, '- a\n\t- b\n\t\t- c‸')).toBe('- a\n\t- b\n\t- c')
    expect(run(outdentItems, '1. a\n    1. b‸\n    2. c\n2. d')).toBe('1. a\n2. b\n    1. c\n3. d')
    expect(run(outdentItems, '> - a\n>     - b‸')).toBe('> - a\n> - b')
  })

  it('leaves a top-level item to the editor', () => {
    expect(run(outdentItems, '- one‸')).toBeNull()
  })
})
