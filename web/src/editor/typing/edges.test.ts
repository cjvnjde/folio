import { undo } from '@codemirror/commands'
import { describe, expect, it } from 'vitest'
import { lineHint } from '../preview/hints'
import { continueMarkdown } from './enter'
import { formatSelection } from './format'
import {
  apply,
  backspace as pressBackspace,
  del as pressDelete,
  editorState,
  show,
  type,
} from '../testing/testState'

const editor = (text: string, revealMarkup = false) => editorState(text, { revealMarkup })
const backspace = (text: string) => show(pressBackspace(editor(text)))
const del = (text: string) => show(pressDelete(editor(text)))
const insert = (text: string, added: string, userEvent = 'input.type', revealMarkup = false) =>
  show(type(editor(text, revealMarkup), added, userEvent))
const move = (text: string, to: number, userEvent = 'select') =>
  show(apply(editor(text), { selection: { anchor: to }, userEvent }))
const replace = (text: string, added: string) =>
  show(type(editor(text), added, added ? 'input.type' : 'delete.selection'))

const code = '```js\nlet a\n```'
const math = '$$\nx\n$$'
const image = '![a](a.png)'
const html = '<div>a</div>'

describe('a click that selects a whole line', () => {
  const click = (text: string) => {
    const { main } = editor(text).selection
    const { anchor, head } = main
    const plain = editor('‸' + text.replaceAll('‸', ''))
    return show(apply(plain, { selection: { anchor, head }, userEvent: 'select.pointer' }))
  }

  it('takes neither its break nor its marker', () => {
    expect(click('- a\n‸- b\n‸- c')).toBe('- a\n- ‸b‸\n- c')
    expect(click('> - [ ] a\n‸> - [ ] b\n‸> - [ ] c')).toBe('> - [ ] a\n> - [ ] ‸b‸\n> - [ ] c')
    expect(click('‸# a\n‸\nb')).toBe('# ‸a‸\n\nb')
    expect(click('- ‸\n‸- b')).toBe('- ‸\n- b')
  })

  it('leaves the marker where several lines are selected', () => {
    expect(click('‸- a\n- b\n‸- c')).toBe('‸- a\n- b‸\n- c')
    expect(click('- ‸a\n- b‸\n- c')).toBe('- ‸a\n- b‸\n- c')
  })
})

describe('a selection of what is hidden', () => {
  const select = (text: string, anchor: number, head: number, userEvent = 'select.pointer') =>
    show(apply(editor('‸' + text), { selection: { anchor, head }, userEvent }))

  it('is only a caret when it holds nothing that shows', () => {
    // From the title over the arrow in the margin, and back.
    expect(select('### bluff', 4, 0)).toBe('### ‸bluff')
    expect(select('### bluff', 0, 4)).toBe('### ‸bluff')
    expect(select('> quote', 2, 0)).toBe('> ‸quote')
    expect(select('> # title', 4, 2)).toBe('> # ‸title')
    expect(select('- [ ] task', 6, 0)).toBe('- [ ] ‸task')
    expect(select('## **bold**', 5, 0)).toBe('## **‸bold**')
    expect(select('a **bold** b', 10, 8)).toBe('a **bold**‸ b')
    expect(select('### bluff', 4, 0, 'select')).toBe('### ‸bluff')
  })

  it('leaves out the marker in front of the text of one line', () => {
    expect(select('### bluff', 9, 0)).toBe('### ‸bluff‸')
    expect(select('### bluff', 0, 6)).toBe('### ‸bl‸uff')
    expect(select('- [ ] task', 10, 0)).toBe('- [ ] ‸task‸')
    // Shift+Home.
    expect(select('### bluff', 9, 0, 'select')).toBe('### ‸bluff‸')
  })

  it('takes the marker with several lines, with everything and for a search', () => {
    expect(select('up\n### bluff', 7, 1)).toBe('u‸p\n### ‸bluff')
    expect(select('### bluff', 0, 9, 'select')).toBe('‸### bluff‸')
    expect(select('### bluff', 0, 4, 'select.search')).toBe('‸### ‸bluff')
  })

  it('takes what is drawn in place of its Markdown', () => {
    expect(select('a $x$ b', 5, 2)).toBe('a ‸$x$‸ b')
    expect(select(`up\n\n${image}`, 4, 15)).toBe(`up\n\n‸${image}‸`)
  })

  it('takes the marker where the Markdown shows', () => {
    const state = apply(editor('‸### bluff', true), {
      selection: { anchor: 4, head: 0 },
      userEvent: 'select.pointer',
    })
    expect(show(state)).toBe('‸### ‸bluff')
  })
})

describe('a selection that covers part of a hidden block', () => {
  it('leaves the fences around code in place', () => {
    expect(replace('up\n```js‸\n‸let a\n```\ndown', 'x')).toBe('up\n```js\nx‸let a\n```\ndown')
    expect(replace('up\n```js‸\n‸let a\n```\ndown', '')).toBe('up\n```js\n‸let a\n```\ndown')
    expect(replace('up\n```js\nlet a‸\n‸```\ndown', 'x')).toBe('up\n```js\nlet ax‸\n```\ndown')
    expect(replace('up\n```js\nlet‸ a\n```\ndo‸wn', 'x')).toBe('up\n```js\nletx‸\n```\nwn')
    expect(replace('u‸p\n```js\nlet‸ a\n```\ndown', 'x')).toBe('ux‸\n```js\n a\n```\ndown')
    expect(replace(`${code}\n‸\ndo‸wn`, 'x')).toBe(`${code}\n\nx‸wn`)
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

describe('an empty line in a quote', () => {
  const table = '> | a |\n> | - |\n'
  it('keeps text out of the table or HTML above', () => {
    expect(insert(`${table}> ‸`, 'x')).toBe(`${table}>\n> x‸`)
    expect(insert('> <div>a</div>\n>‸', 'x')).toBe('> <div>a</div>\n>\n>x‸')
    expect(insert(`${table}> ‸`, '| b |', 'input.paste')).toBe(`${table}> | b |‸`)
    expect(del(`${table.trim()}‸\n>\n> b`)).toBe(`${table}>\n> ‸b`)
  })
  it('keeps text out of the rule or the list below', () => {
    expect(insert('> ‸\n> ---', 'x')).toBe('> x‸\n>\n> ---')
    expect(insert('> ‸\n> 2. b', 'x')).toBe('> x‸\n>\n> 2. b')
    expect(insert('> ‸\n> 2. b', '*')).toBe('> \\*‸\n>\n> 2. b')
    expect(del('> a‸\n>\n> ---')).toBe('> a\n>\n> ‸---')
  })
  it('goes with its marks', () => {
    expect(del('> a‸\n>\n> b')).toBe('> a‸\n> b')
    expect(del('> a\n>‸\n> # b')).toBe('> a\n> # ‸b')
    expect(del('> a\n>‸\n> ```\n> b\n> ```')).toBe('> a\n> ```\n> ‸b\n> ```')
  })
  it('is text in a code block', () => {
    expect(del('```\n>‸\n>b\n```')).toBe('```\n>‸>b\n```')
    expect(backspace('```\n‸>\nb\n```')).toBe('```\n‸>\nb\n```')
  })
  it('keeps a numbered list when its first item becomes text', () => {
    const changes = { from: 2, to: 5 }
    expect(show(apply(editor('> 1. ‸a\n> 2. b'), { changes, userEvent: 'delete' }))).toBe('> ‸a\n>\n> 2. b')
  })
})

describe('an empty list item right below text', () => {
  // Markdown takes it for text there, or for the underline of a heading.
  it('stays an item when its text is deleted', () => {
    expect(backspace('up\n- a‸\n- b')).toBe('up\n\n- ‸\n- b')
    expect(backspace('up\n1. a‸\n2. b')).toBe('up\n\n1. ‸\n2. b')
    expect(backspace('> [!NOTE]\n> - a‸')).toBe('> [!NOTE]\n>\n> - ‸')
    expect(backspace('1. up\n   - a‸')).toBe('1. up\n\n   - ‸')
    expect(replace('up\n- ‸one two‸', '')).toBe('up\n\n- ‸')
    // These are items there, too.
    for (const text of ['up\n- [ ] ‸', '- up\n- ‸', '# up\n- ‸'])
      expect(backspace(text.replace('‸', 'a‸'))).toBe(text)
    // This was none before.
    expect(backspace('up\n2. ab‸')).toBe('up\n2. a‸')
  })
  it('is one when a line gets its mark from a menu', () => {
    const format = (text: string, kind: 'bullet' | 'number') => {
      const state = editor(text)
      return show(apply(state, formatSelection(state, kind)))
    }
    expect(format('> [!NOTE]\n> ‸', 'bullet')).toBe('> [!NOTE]\n>\n> - ‸')
    expect(format('> [!NOTE]\n> up\n> ‸', 'number')).toBe('> [!NOTE]\n> up\n>\n> 1. ‸')
    expect(format('1. up\n2. ‸\n3. down', 'bullet')).toBe('1. up\n\n- ‸\n3. down')
  })
  it('stays one when Enter moves its text down', () => {
    const enter = (text: string) => {
      let state = editor(text)
      continueMarkdown({ state, dispatch: (tr) => (state = tr.state) })
      return show(state)
    }
    expect(enter('up\n- ‸a\n- b')).toBe('up\n\n-\n- ‸a\n- b')
    expect(enter('up\n1. ‸a\n2. b')).toBe('up\n\n1.\n2. ‸a\n3. b')
    expect(enter('> up\n> - ‸a')).toBe('> up\n>\n> -\n> - ‸a')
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

  it('takes a ">" for text like any other character', () => {
    expect(insert('> up\n‸', '>')).toBe('> up\n\n\\>‸')
    expect(insert('> [!NOTE] up\n> text\n‸', '>')).toBe('> [!NOTE] up\n> text\n\n\\>‸')
    expect(insert('> up\n> ‸', '>')).toBe('> up\n> \\>‸')
  })

  it('does not turn text above a rule into a heading', () => {
    expect(insert('‸\n---', 'x')).toBe('x‸\n\n---')
    expect(insert('x\n‸', '---', 'input.complete')).toBe('x\n\n---‸')
    expect(replace('‸# up‸\n---', 'x')).toBe('x‸\n\n---')
    expect(insert('- up\n‸text\n---', '\n', 'input')).toBe('- up\n\n‸text\n\n---')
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

  it('keeps a numbered list when something else is written over its first item', () => {
    expect(replace('up\n\n‸1. one‸\n2. two', 'x')).toBe('up\n\nx‸\n\n2. two')
    expect(replace('‸1. one\n   more‸\n2. two', 'x')).toBe('x‸\n\n2. two')
    expect(replace('‸1. one‸\n   more\n2. two', 'x')).toBe('x‸\n   more\n\n2. two')
    expect(insert('‸1. one‸\n2. two', 'x\ny', 'input.paste')).toBe('x\ny‸\n\n2. two')
    expect(insert('‸1. one‸\n2. two', '- x', 'input.paste')).toBe('- x‸\n\n2. two')
    // The item is still there, or another one is.
    expect(insert('‸1. one‸\n2. two', 'x\n1. y', 'input.paste')).toBe('x\n1. y‸\n2. two')
    expect(insert('‸1. one\n2. two', 'x\n', 'input.paste')).toBe('1. x\n   ‸one\n2. two')
    expect(replace('1. ‸one‸\n2. two', 'x')).toBe('1. x‸\n2. two')
  })

  it('keeps a numbered list when its first items are deleted below a line of text', () => {
    const remove = (marked: string) => show(type(editor(marked), '', 'delete.selection'))
    expect(remove('up\n‸1. one\n‸2. two\n3. three')).toBe('up\n\n‸2. two\n3. three')
    expect(remove('up\n‸1. one\n2. two\n‸3. three')).toBe('up\n\n‸3. three')
    expect(remove('u‸p\n1. one\n2. ‸two\n3. three')).toBe('u‸two\n\n3. three')
    expect(remove('‸1. ‸one\n   - more\n2. two')).toBe('‸one\n   - more\n\n2. two')
    // What is left of the list still holds the rest.
    expect(remove('up\n1. one\n   m‸ore\n2. ‸two\n3. three')).toBe('up\n1. one\n   m‸two\n3. three')
    expect(remove('up\n1. one\n‸2. two\n‸3. three')).toBe('up\n1. one\n‸3. three')
    expect(remove('up\n‸- one\n‸- two')).toBe('up\n‸- two')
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

  it('adds a pasted picture to the one before it, and keeps the lines below in the same block', () => {
    const other = '![b](b.png)'
    expect(insert(`${image}‸`, other, 'input.paste')).toBe(`${image} ${other}‸`)
    expect(insert(`${image}‸`, `${other}\ntext\n`, 'input.paste')).toBe(`${image} ${other}\ntext\n‸`)
    expect(insert(`> ${image}‸`, `${other}\ntext`, 'input.paste')).toBe(`> ${image} ${other}\n> text‸`)
    expect(insert(`- ${image}‸\n- b`, `${other}\n${other}`, 'input.paste')).toBe(
      `- ${image} ${other}\n  ${other}‸\n- b`,
    )
    expect(insert(`1. ${image}‸`, `${other}\n\ntext`, 'input.paste')).toBe(`1. ${image} ${other}\n\n   text‸`)
  })

  it('leaves the line of an item or a quote to the text in front of its picture', () => {
    expect(insert(`- [ ] ‸${image}`, 'x')).toBe(`- [ ] x‸\n  ${image}`)
    expect(insert(`1. ‸${image} ${image}`, 'x')).toBe(`1. x‸\n   ${image} ${image}`)
    expect(insert(`> - ‸${image}`, 'x', 'input.paste')).toBe(`> - x‸\n>   ${image}`)
    expect(insert(`> ‸${image}`, 'x')).toBe(`> x‸\n> ${image}`)
    expect(insert(`> ‸${image}`, '#')).toBe(`> #‸\n> ${image}`)
    expect(insert(`> ‸${image}`, '>')).toBe(`> \\>‸\n> ${image}`)
    // The next letter goes on after the first one.
    expect(show(type(type(editor(`- ‸${image}`), 'a'), 'b'))).toBe(`- ab‸\n  ${image}`)
  })

  it('stays in the item or the quote after its picture', () => {
    expect(insert(`- [ ] ${image}‸\n- [ ] next`, 'x')).toBe(`- [ ] ${image}\n  x‸\n- [ ] next`)
    expect(insert(`- one\n  ${image}‸`, 'x')).toBe(`- one\n  ${image}\n  x‸`)
    expect(insert(`> - ${image}‸`, 'x')).toBe(`> - ${image}\n>   x‸`)
    expect(insert(`> [!note]\n> ${image}‸`, 'x')).toBe(`> [!note]\n> ${image}\n> x‸`)
  })

  it('goes on in the line where a picture is part of the text', () => {
    expect(insert(`- [ ] text ${image}‸`, 'x')).toBe(`- [ ] text ${image}x‸`)
    expect(insert(`- [ ] text ‸${image}`, 'x')).toBe(`- [ ] text x‸${image}`)
    expect(insert(`‸${image} text`, 'x')).toBe(`x‸${image} text`)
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
