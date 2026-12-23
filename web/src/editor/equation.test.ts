import type { TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { leaveEquation } from './equation'
import { formatting } from './presentation'
import { insertBlock } from './insert'
import { backspace, editorState, show, type } from './testState'

// A view that only keeps the state, which is all these commands need.
function editor(text: string, source = false) {
  let state = editorState(text, { source })
  const view = {
    get state() {
      return state
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state
    },
    focus() {},
  } as unknown as EditorView
  return {
    view,
    insert: () => insertBlock(view, 'equation'),
    leave: () => leaveEquation(view),
    type(typed: string) {
      for (const ch of typed) state = type(state, ch)
    },
    backspace() {
      state = backspace(state)
    },
    get open() {
      return !!state.facet(formatting)?.revealed
    },
    get text() {
      return show(state)
    },
  }
}

function inserted(text: string, source = false) {
  const current = editor(text, source)
  current.insert()
  return current.text
}

describe('inline equations', () => {
  it('go into the text at the caret with their sample selected', () => {
    expect(inserted('Area ‸ here')).toBe('Area $‸x^2‸$ here')
    expect(inserted('- ‸')).toBe('- $‸x^2‸$')
    expect(inserted('‸# Title')).toBe('# $‸x^2‸$Title')
    expect(inserted('‸', true)).toBe('$‸x^2‸$')
  })

  it('keep clear of a digit or dollar sign that would break them', () => {
    expect(inserted('‸5 apples')).toBe('$‸x^2‸$ 5 apples')
    expect(inserted('US$‸')).toBe('US$ $‸x^2‸$')
  })

  it('take the selected words, without the hidden backslashes', () => {
    expect(inserted('Then ‸a\\_1 + b‸ holds')).toBe('Then $a_1 + b$‸ holds')
    expect(inserted('Then ‸**a** b‸ holds')).toBe('Then **a** b$‸x^2‸$ holds')
  })

  it('stay out of code, links, formulas and pictures', () => {
    expect(inserted('Run `a‸b` now')).toBe('Run `ab`$‸x^2‸$ now')
    expect(inserted('```\na‸b\n```')).toBe('```\nab\n```\n\n$‸x^2‸$\n\n')
    expect(inserted('![](a.png)‸')).toBe('![](a.png)\n\n$‸x^2‸$\n\n')
  })

  it('accept spaces and commands as they are typed, and close on Enter', () => {
    const current = editor('So ‸')
    current.insert()
    current.type('E = \\frac{a}{b} ')
    expect(current.text).toBe('So $E = \\frac{a}{b} ‸$')
    expect(current.open).toBe(true)
    expect(current.leave()).toBe(true)
    expect(current.text).toBe('So $E = \\frac{a}{b}$‸')
    expect(current.open).toBe(false)
    expect(current.leave()).toBe(false)
  })

  it('stay open and inside their line when emptied, and then go away', () => {
    const text = '‸\n\n# Next'
    const current = editor(text)
    current.insert()
    current.backspace()
    expect(current.text).toBe('$‸ $\n\n# Next')
    current.type('a')
    expect(current.text).toBe('$a‸ $\n\n# Next')
    expect(current.open).toBe(true)
    current.backspace()
    current.backspace()
    expect(current.text).toBe(text)
    current.insert()
    current.backspace()
    current.leave()
    expect(current.text).toBe(text)
  })

  it('lose an unfinished ending when the caret moves away', () => {
    const current = editor('So ‸')
    current.insert()
    current.type('a \\')
    expect(current.text).toBe('So $a \\‸$')
    current.view.dispatch({ selection: { anchor: 1 }, userEvent: 'select' })
    expect(current.text).toBe('S‸o $a$')
    expect(current.open).toBe(false)
  })
})
