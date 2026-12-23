import { history, undo } from '@codemirror/commands'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import type { EditorProps } from './types'
import { blockEdges, separateBlocks } from './edges'
import { formatKeys } from './format'
import { lineHint } from './hints'
import { besideBlocks } from './input'
import { literalTyping } from './literal'
import { markdownSupport } from '../markdown/grammar'
import { preview } from './preview'

// A "‸" in the text marks the caret.
function editor(marked: string, revealMarkup = false) {
  const at = marked.indexOf('‸')
  const text = marked.slice(0, at) + marked.slice(at + 1)
  const props = { doc: { id: 'note', text }, source: false, revealMarkup } as EditorProps
  return EditorState.create({
    doc: text,
    selection: { anchor: at },
    extensions: [
      history(),
      literalTyping,
      separateBlocks,
      formatKeys,
      besideBlocks,
      blockEdges,
      preview(() => props),
      markdownSupport,
    ],
  })
}
function show(state: EditorState) {
  const { head } = state.selection.main
  return state.sliceDoc(0, head) + '‸' + state.sliceDoc(head)
}
const apply = (state: EditorState, spec: TransactionSpec) => state.update(spec).state
function backspace(marked: string) {
  const state = editor(marked),
    { head } = state.selection.main
  return show(apply(state, { changes: { from: head - 1, to: head }, userEvent: 'delete.backward' }))
}
function del(marked: string) {
  const state = editor(marked),
    { head } = state.selection.main
  return show(apply(state, { changes: { from: head, to: head + 1 }, userEvent: 'delete.forward' }))
}
function insert(marked: string, text: string, userEvent = 'input.type', revealMarkup = false) {
  const state = editor(marked, revealMarkup)
  return show(apply(state, { ...state.replaceSelection(text), userEvent }))
}
function move(marked: string, to: number, userEvent = 'select') {
  return show(apply(editor(marked), { selection: { anchor: to }, userEvent }))
}

const code = '```js\nlet a\n```'
const math = '$$\nx\n$$'
const image = '![a](a.png)'
const html = '<div>a</div>'

// Two "‸" mark a selection.
function replace(marked: string, text: string) {
  const from = marked.indexOf('‸')
  const state = apply(editor(marked.replace('‸', '\0').replace('‸', '').replace('\0', '‸')), {
    selection: { anchor: from, head: marked.lastIndexOf('‸') - 1 },
    userEvent: 'select',
  })
  const userEvent = text ? 'input.type' : 'delete.selection'
  return show(apply(state, { ...state.replaceSelection(text), userEvent }))
}

describe('a selection that covers part of a hidden block', () => {
  it('leaves the fences around code in place', () => {
    expect(replace('up\n```js‸\n‸let a\n```\ndown', 'x')).toBe('up\n```js\nx‸let a\n```\ndown')
    expect(replace('up\n```js‸\n‸let a\n```\ndown', '')).toBe('up\n```js\n‸let a\n```\ndown')
    expect(replace('up\n```js\nlet a‸\n‸```\ndown', 'x')).toBe('up\n```js\nlet ax‸\n```\ndown')
    expect(replace('up\n```js\nlet‸ a\n```\ndo‸wn', 'x')).toBe('up\n```js\nletx‸\n```\nwn')
    expect(replace('u‸p\n```js\nlet‸ a\n```\ndown', 'x')).toBe('ux‸\n```js\n a\n```\ndown')
    expect(replace('```js\nlet‸ a\n```\n\nmid\n\n```js\nlet‸ b\n```', '')).toBe(
      '```js\nlet‸\n```\n\n\n\n```js\n b\n```',
    )
  })

  it('keeps the text beside other blocks on its own line', () => {
    for (const block of [math, html, '| A |\n| --- |\n| 1 |']) {
      expect(replace(`u‸p\n\n‸${block}`, 'x')).toBe(`ux‸\n\n${block}`)
      expect(replace(`up\n\n${block}‸\n\ndo‸wn`, '')).toBe(`up\n\n${block}‸\n\nwn`)
    }
  })

  it('removes a blank line only where the block can do without it', () => {
    expect(replace(`up‸\n‸\n${math}`, '')).toBe(`up‸\n${math}`)
    expect(replace('| A |\n| --- |\n| 1 |‸\n‸\ndown', '')).toBe('| A |\n| --- |\n| 1 |‸\n\ndown')
  })

  it('does not pull the text below into a table or HTML', () => {
    for (const block of [html, '| A |\n| --- |\n| 1 |'])
      expect(replace(`${block}\n‸\n${image}\ndo‸wn`, '')).toBe(`${block}\n\n‸wn`)
    expect(replace(`${html}\n‸\n${image}\ndo‸wn`, 'x')).toBe(`${html}\n\nx‸wn`)
    expect(replace('up\n‸\ndo‸wn', '')).toBe('up\n‸wn')
  })

  it('does not indent a block with the spaces of an empty line', () => {
    expect(del(`up\n\n ‸\n${math}`)).toBe(`up\n\n‸${math}`)
  })

  it('still removes whole lines and whole blocks', () => {
    expect(replace('```js\nlet a\n‸let b\n‸```', '')).toBe('```js\nlet a\n‸```')
    expect(replace(`‸up\n‸${code}`, '')).toBe(`‸${code}`)
    expect(replace(`u‸p\n${code}\ndo‸wn`, 'x')).toBe('ux‸wn')
    expect(replace('```js\n‸let a‸\n```', 'x')).toBe('```js\nx‸\n```')
  })
})

describe('the caret and hidden code fences', () => {
  it('passes over a fence in the direction it moves', () => {
    expect(move(`‸up\n${code}\ndown`, 5)).toBe('up\n```js\n‸let a\n```\ndown')
    expect(move('up\n```js\nlet a‸\n```\ndown', 17)).toBe(`up\n${code}\n‸down`)
    expect(move(`up\n${code}\n‸down`, 17)).toBe('up\n```js\nlet a‸\n```\ndown')
    expect(move('up\n```js\n‸let a\n```\ndown', 5)).toBe(`up‸\n${code}\ndown`)
  })

  it('puts a click on a fence into the code', () => {
    expect(move(`‸up\n${code}\ndown`, 5, 'select.pointer')).toBe('up\n```js\n‸let a\n```\ndown')
    expect(move(`‸up\n${code}\ndown`, 17, 'select.pointer')).toBe('up\n```js\nlet a‸\n```\ndown')
  })

  it('stays after a block that ends the note', () => {
    expect(move('```js\nlet a‸\n```', 13)).toBe(`${code}‸`)
  })
})

describe('deleting next to a block', () => {
  it('never joins text to hidden Markdown', () => {
    for (const block of [math, image]) {
      expect(backspace(`${block}\n‸text`)).toBe(`${block}‸\ntext`)
      expect(del(`text‸\n${block}`)).toBe(`text\n‸${block}`)
    }
    expect(backspace(`${code}\n‸text`)).toBe('```js\nlet a‸\n```\ntext')
    expect(del(`text‸\n${code}`)).toBe('text\n```js\n‸let a\n```')
  })

  it('keeps the only blank line a block needs', () => {
    const table = '| A |\n| - |\n| 1 |'
    expect(backspace(`${table}\n\n‸text`)).toBe(`${table}‸\n\ntext`)
    expect(backspace(`${table}\n‸\ntext`)).toBe(`${table}‸\n\ntext`)
    expect(backspace(`${html}\n\n‸text`)).toBe(`${html}‸\n\ntext`)
    expect(del('text‸\n\n---')).toBe('text\n\n‸---')
    expect(backspace(`${table}\n\n\n‸text`)).toBe(`${table}\n\n‸text`)
  })

  it('keeps the fences around code and removes an empty block whole', () => {
    expect(backspace('up\n```js\n‸let a\n```')).toBe('up\n```js\n‸let a\n```')
    expect(del('up\n```js\nlet a‸\n```\ndown')).toBe('up\n```js\nlet a‸\n```\ndown')
    expect(backspace('up\n\n```js\n‸\n```\n\ndown')).toBe('up\n\n‸\n\ndown')
  })

  it('joins ordinary lines, without the hidden marker of the second', () => {
    expect(backspace('one\n‸two')).toBe('one‸two')
    expect(del('one‸\n- two')).toBe('one‸two')
    expect(del('one‸\n## two')).toBe('one‸two')
  })
})

describe('writing next to a block', () => {
  it('starts a paragraph under a table, HTML or a to-do list', () => {
    for (const block of ['| A |\n| - |\n| 1 |', html, '- [ ] todo'])
      expect(insert(`${block}\n‸`, 'x')).toBe(`${block}\n\nx‸`)
  })

  it('leaves neighbors alone that Markdown keeps apart', () => {
    for (const block of [code, math, '# Title']) expect(insert(`${block}\n‸`, 'x')).toBe(`${block}\nx‸`)
    expect(insert('text\n‸', 'x')).toBe('text\nx‸')
  })

  it('does not turn text above a rule into a heading', () => {
    expect(insert('‸\n---', 'x')).toBe('x‸\n\n---')
    expect(insert('x\n‸', '---', 'input.complete')).toBe('x\n\n---‸')
  })

  it('undoes the blank line together with the text', () => {
    let state = editor(`${html}\n‸`)
    state = apply(state, { ...state.replaceSelection('x'), userEvent: 'input.type' })
    undo({
      state,
      dispatch: (tr) => {
        state = tr.state
      },
    })
    expect(show(state)).toBe(`${html}\n‸`)
  })

  it('keeps a numbered list when its first item becomes text', () => {
    const state = editor('1. ‸one\n2. two')
    expect(show(apply(state, { changes: { from: 0, to: 3 }, userEvent: 'delete.backward' }))).toBe(
      '‸one\n\n2. two',
    )
  })

  it('gives pasted or dropped text its own line beside an image', () => {
    expect(insert(`4\n${image}‸\nlast`, 'new', 'input.paste')).toBe(`4\n${image}\nnew‸\nlast`)
    expect(insert(`4\n‸${image}`, 'new', 'input.paste')).toBe(`4\nnew‸\n${image}`)
    expect(insert(`- one\n  ‸${image}`, 'new', 'input.drop')).toBe(`- one\n  new‸\n  ${image}`)
    expect(insert(`${image}‸`, 'two\nlines', 'input.paste')).toBe(`${image}\ntwo\nlines‸`)
    // A line break typed there needs no second one.
    expect(insert(`${image}‸`, '\n', 'input')).toBe(`${image}\n‸`)
    // Source and revealed Markdown take the text exactly where it is put.
    expect(insert(`${image}‸`, 'new', 'input.paste', true)).toBe(`${image}new‸`)
  })

  it('leaves the text alone where Markdown is shown', () => {
    const state = editor(`${html}\n‸`, true)
    expect(show(apply(state, { ...state.replaceSelection('x'), userEvent: 'input.type' }))).toBe(
      `${html}\nx‸`,
    )
  })
})

describe('the hint on an empty line', () => {
  it('suggests commands on any blank line, but not inside code', () => {
    expect(lineHint(editor(`${image}\n‸\n`))?.text).toBe('Write, or type / for commands')
    expect(lineHint(editor(`${image}\n\n‸`))?.text).toBe('Write, or type / for commands')
    expect(lineHint(editor('```js\n‸\n```'))).toBeNull()
  })
})
