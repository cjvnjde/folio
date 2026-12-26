import { Text, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { equationAt, isBlank, leaveEquation, rewrite } from './equation'
import { insertBlock } from '../insert/insert'
import { openEquation } from '../text/presentation'
import { revealBlock } from '../text/reveal'
import { editorState, show } from '../testing/testState'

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
    leave: (before?: boolean) => leaveEquation(view, before),
    open: (from: number) => view.dispatch({ effects: revealBlock.of(from) }),
    /** Gives the open equation other LaTeX, as its field does. */
    write(latex: string) {
      const changes = rewrite(state.doc, state.facet(openEquation)!, latex)
      if (changes) view.dispatch({ changes, filter: false })
    },
    get isOpen() {
      return !!state.facet(openEquation)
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
  it('go into the text at the caret, with an empty box selected', () => {
    expect(inserted('Area ‸ here')).toBe('Area $‸\\square‸$ here')
    expect(inserted('- ‸')).toBe('- $‸\\square‸$')
    expect(inserted('‸# Title')).toBe('# $‸\\square‸$Title')
    expect(inserted('‸', true)).toBe('$‸\\square‸$')
  })

  it('keep clear of a digit or dollar sign that would break them', () => {
    expect(inserted('‸5 apples')).toBe('$‸\\square‸$ 5 apples')
    expect(inserted('US$‸')).toBe('US$ $‸\\square‸$')
  })

  it('take the selected words, without the hidden backslashes', () => {
    expect(inserted('Then ‸a\\_1 + b‸ holds')).toBe('Then $a_1 + b$‸ holds')
    expect(inserted('Then ‸**a** b‸ holds')).toBe('Then **a** b$‸\\square‸$ holds')
  })

  it('stay out of code, links, formulas and pictures', () => {
    expect(inserted('Run `a‸b` now')).toBe('Run `ab`$‸\\square‸$ now')
    expect(inserted('```\na‸b\n```')).toBe('```\nab\n```\n\n$‸\\square‸$\n\n')
    expect(inserted('![](a.png)‸')).toBe('![](a.png)\n\n$‸\\square‸$\n\n')
  })
})

const read = (text: string) => equationAt(Text.of(text.split('\n')), { from: 0, to: text.length })

describe('the Markdown of an equation', () => {
  it('is LaTeX between dollar signs', () => {
    expect(read('$ x^2$')).toEqual({ from: 2, to: 5, source: 'x^2', display: false, fenced: false })
    expect(read('$$x$$')).toMatchObject({ from: 2, source: 'x', display: true, fenced: false })
    expect(read('$$\nx\n\n$$  ')).toEqual({ from: 3, to: 4, source: 'x', display: true, fenced: true })
    for (const text of ['x', '$', '$$', '$x']) expect(read(text)).toBeNull()
  })

  it.each(['', '\\square', ' {}^{\\square}', '\\square_{}'])('has nothing in it when it is “%s”', (source) =>
    expect(isBlank(source)).toBe(true),
  )
  it.each(['0', '\\squarefoo', '\\frac{\\square}{}'])('has something in it when it is “%s”', (source) =>
    expect(isBlank(source)).toBe(false),
  )

  const written = (text: string, latex: string) => {
    const doc = Text.of(text.split('\n'))
    const change = rewrite(doc, { from: 0, to: text.length }, latex)
    return change && doc.replace(change.from, change.to, Text.of(change.insert.split('\n'))).toString()
  }
  it('stays whole, whatever is written in it', () => {
    expect(written('$x$', 'a\n b % why\n+ c')).toBe('$a b + c$')
    expect(written('$x$', '50 \\% of 5$')).toBe('$50 \\% of 5\\$$')
    expect(written('$$x$$', '5$')).toBe('$$5\\text{\\textdollar}$$')
    expect(written('$x$', 'a \\')).toBe('$a$')
    expect(written('$x$', 'a \\\\')).toBe('$a \\\\$')
    expect(written('$x$', '$y$')).toBe('$y$')
    expect(written('$x$', '')).toBe('$\\square$')
  })
  it('keeps its lines between two fences', () => {
    expect(written('$$\nx\n$$', 'a\n\n$$\nb % why')).toBe('$$\na\n\n\nb % why\n$$')
    expect(written('$$\n$$', 'a')).toBe('$$\na\n$$')
  })
  it('does not change without need', () => {
    expect(written('$ x $', 'x')).toBeNull()
    expect(written('$$ x$$', 'y')).toBe('$$ y$$')
  })
})

describe('an open equation', () => {
  it('is left with the caret beside it, or in the next line', () => {
    const inline = editor('So $x$ ‸holds')
    inline.open(4)
    inline.write('x^2')
    expect(inline.leave()).toBe(true)
    expect(inline.text).toBe('So $x^2$‸ holds')
    expect(inline.isOpen).toBe(false)
    expect(inline.leave()).toBe(false)
    inline.open(4)
    inline.leave(true)
    expect(inline.text).toBe('So ‸$x^2$ holds')

    const block = editor('A‸\n\n$$\nx\n$$\n\nB')
    block.open(4)
    block.leave()
    expect(block.text).toBe('A\n\n$$\nx\n$$\n‸\nB')
    block.open(4)
    block.leave(true)
    expect(block.text).toBe('A\n‸\n$$\nx\n$$\n\nB')
  })

  it('keeps a box where something is missing', () => {
    const current = editor('So ‸')
    current.insert()
    current.write('\\frac{1}{\\square}')
    current.leave()
    expect(current.text).toBe('So $\\frac{1}{\\square}$‸')
  })

  it.each([
    ['So ‸ holds', 'equation', 'So ‸ holds'],
    ['A\n\n‸B', 'math', 'A\n\nB\n‸\n'],
    ['A\n\n‸\n\nB', 'math', 'A\n‸\n\nB'],
    ['‸', 'math', '‸\n'],
  ] as const)(
    'goes away without a trace of its dollar signs when it is left empty, in %j',
    (text, kind, left) => {
      const current = editor(text)
      insertBlock(current.view, kind)
      expect(current.isOpen).toBe(true)
      current.leave()
      expect(current.isOpen).toBe(false)
      expect(current.text).toBe(left)
    },
  )

  it('stays when the text around it changes', () => {
    const current = editor('So $x$ ‸holds')
    current.open(4)
    current.view.dispatch({ changes: { from: 0, insert: 'And ' } })
    current.write('y')
    expect(current.text).toBe('And So $y$ ‸holds')
    expect(current.isOpen).toBe(true)
    current.view.dispatch({ changes: { from: 7, to: 10 } })
    expect(current.isOpen).toBe(false)
  })
})
