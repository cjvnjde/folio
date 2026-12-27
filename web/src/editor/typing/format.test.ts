import { insertNewlineAndIndent } from '@codemirror/commands'
import type { EditorState, Transaction } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import type { Format } from '../types'
import { continueMarkdown } from './enter'
import { activeFormats, currentBlock, formatSelection } from './format'
import { formatting } from '../text/presentation'
import { revealBlock } from '../text/reveal'
import { backspace, editorState, show, type as typeAt } from '../testing/testState'

function editor(text: string, anchor = 0, head = anchor) {
  const selected = head === anchor ? '' : text.slice(anchor, head) + '‸'
  return editorState(text.slice(0, anchor) + '‸' + selected + text.slice(head))
}

function visible(state: EditorState) {
  let pos = 0,
    result = ''
  state.facet(formatting)!.hidden.between(0, state.doc.length, (from, to) => {
    result += state.sliceDoc(pos, from)
    pos = to
  })
  return result + state.sliceDoc(pos)
}

const type = (state: EditorState, text: string) =>
  Array.from(text).reduce((next, ch) => typeAt(next, ch), state)
function enter(state: EditorState) {
  const dispatch = (tr: Transaction) => (state = tr.state)
  if (!continueMarkdown({ state, dispatch })) insertNewlineAndIndent({ state, dispatch })
  return state
}

describe('a new line in formatted text', () => {
  it('ends a bold list item where its bold text ends', () => {
    let state = editor('')
    state = state.update(formatSelection(state, 'bullet')).state
    state = state.update(formatSelection(state, 'bold')).state
    state = type(enter(type(state, 'one')), 'two')
    expect(state.sliceDoc()).toBe('- **one**\n- two')
  })

  it.each([
    ['- a **b‸** c', '- a **b**\n- ‸c'],
    ['- a **‸b** c', '- a \n- ‸**b** c'],
    ['- ***b‸***', '- ***b***\n- ‸'],
    ['> a ~~b‸~~', '> a ~~b~~\n> ‸'],
    ['1. a `b‸`\n2. c', '1. a `b`\n2. ‸\n3. c'],
    ['- [ ] [b‸](u)', '- [ ] [b](u)\n- [ ] ‸'],
    ['# a **b‸**', '# a **b**\n‸'],
    ['a **b‸** c', 'a **b**\n‸c'],
    ['a **‸b** c', 'a \n‸**b** c'],
  ])('goes outside the format at its edge in %s', (before, after) => {
    expect(show(enter(editorState(before)))).toBe(after)
  })

  it.each([
    ['- a **one ‸two** b', '- a **one**\n- **‸two** b'],
    ['- **one‸ two**', '- **one**\n- **‸two**'],
    ['1. ***o‸ne***\n2. two', '1. ***o***\n2. ***‸ne***\n3. two'],
    ['> <u>a **b‸c** d</u>', '> <u>a **b**</u>\n> <u>**‸c** d</u>'],
    ['- [on‸e](u)', '- [on](u)\n- [‸e](u)'],
    ['## a ~~b‸c~~', '## a ~~b~~\n~~‸c~~'],
  ])('ends the format and starts it again in the middle of %s', (before, after) => {
    expect(show(enter(editorState(before)))).toBe(after)
  })

  it.each([
    ['‸**one two**‸', '\n‸'],
    ['a **‸one‸ two** b', 'a \n‸**two** b'],
    ['**one ‸two‸ three**', '**one**\n**‸three**'],
    ['[one ‸two‸ three](u)', '[one](u)\n[‸three](u)'],
  ])('takes the place of the selection in %s', (before, after) => {
    expect(show(enter(editorState(before)))).toBe(after)
  })

  it.each([
    ['**on‸e**', 'x\n\ny', '**onx**\n\n**y‸e**'],
    ['**‸one‸ two**', 'x\n\ny\n\nz', '**x**\n\n**y**\n\n**z‸ two**'],
    ['[on‸e](u)', 'x\n\ny', '[onx](u)\n\n[y‸e](u)'],
    ['> **on‸e**', 'x\n\ny', '> **onx**\n>\n> **y‸e**'],
    ['**on‸e**', 'x\n- y\n- z', '**onx**\n- **y**\n- **z‸e**'],
    ['**on‸e**', 'x\n', '**onx**\n**‸e**'],
    // With a syntax of its own, only the first line goes into the format.
    ['**one‸ two**', 'x\n\ny `z`', '**onex**\n\ny `z`‸ **two**'],
    // The lines of one paragraph can be in one format.
    ['**on‸e**', 'x\ny', '**onx\ny‸e**'],
    ['# **on‸e**', 'x\ny', '# **onx**\n**y‸e**'],
  ])('in what is pasted into %s gives each line its own marks', (before, text, after) => {
    expect(show(typeAt(editorState(before), text, 'input.paste'))).toBe(after)
  })
})

describe('a space at the start of formatted text', () => {
  it.each([
    ['a **‸bold** b', 'a  **‸bold** b'],
    ['***‸b***', ' ***‸b***'],
    ['a ~~‸b~~', 'a  ~~‸b~~'],
    ['a [‸b](u)', 'a  [‸b](u)'],
  ])('goes before the hidden marks of %s, which would no longer be marks', (before, after) => {
    expect(show(type(editorState(before), ' '))).toBe(after)
  })

  it('leaves the next words in the format', () => {
    expect(type(editorState('a **‸bold**'), ' x').sliceDoc()).toBe('a  **xbold**')
  })
})

describe('block formats over several lines', () => {
  const all = (text: string) => editor(text, 0, text.length)
  const format = (text: string, kind: Format) => {
    const state = all(text)
    return state.update(formatSelection(state, kind)).state.sliceDoc()
  }

  it('leave the blank lines between them alone', () => {
    expect(format('one\n\ntwo\n\nthree', 'bullet')).toBe('- one\n\n- two\n\n- three')
    expect(format('one\n\ntwo\n\nthree', 'number')).toBe('1. one\n\n2. two\n\n3. three')
    expect(format('- one\n\n- two', 'bullet')).toBe('one\n\ntwo')
    expect(currentBlock(all('# one\n\n# two'))).toBe('h1')
  })
  it('quote the blank lines too, which would end the quote', () => {
    expect(format('one\n\ntwo', 'quote')).toBe('> one\n> \n> two')
    expect(format('> one\n>\n> two', 'quote')).toBe('one\n\ntwo')
    expect(currentBlock(all('> one\n>\n> two'))).toBe('quote')
  })
  it('start a list on an empty line', () => {
    expect(format('', 'bullet')).toBe('- ')
    expect(format('\n', 'number')).toBe('1. \n')
  })
  it.each([
    ['the properties', '---\ntags:\n  - a\n---\n'],
    ['code', '```md\n- a\n\n# b\n```\n\n'],
    ['a table', '| a |\n| - |\n| b |\n\n'],
    ['an equation', '$$\nx\n$$\n\n'],
    ['a rule', '---\n\n'],
  ])('leave %s as they are', (_, block) => {
    expect(format(`${block}one\n\ntwo`, 'h1')).toBe(`${block}# one\n\n# two`)
    expect(format(`${block}one\n\ntwo`, 'number')).toBe(`${block}1. one\n\n2. two`)
    expect(format(`${block}- one`, 'text')).toBe(`${block}one`)
    expect(currentBlock(all(`${block}# one`))).toBe('h1')
  })
  it('do not close or open a collapsible block', () => {
    const block = '<details><summary>Title</summary>\n\none\n\n</details>'
    expect(format(block, 'bullet')).toBe(block.replace('one', '- one'))
    expect(format(block, 'quote')).toMatch(/> one\n> \n<\/details>$/)
  })
  it('do nothing to code right below the hidden properties', () => {
    const text = '---\ntitle: x\n---\n```\na\n```'
    const state = editor(text, 0)
    expect(state.update(formatSelection(state, 'bullet')).state.sliceDoc()).toBe(text)
  })
  it('do nothing with the caret in code', () => {
    const state = editor('```\n# a comment\n```', 6)
    for (const kind of ['h2', 'bullet', 'quote', 'text'] as const)
      expect(state.update(formatSelection(state, kind)).state.sliceDoc()).toBe(state.sliceDoc())
    expect(currentBlock(state)).toBe(null)
  })
  it('quote code as a whole, and take it out again as it was', () => {
    const code = 'one\n\n```py\n> a\n    - b\n```'
    const quoted = '> one\n> \n> ```py\n> > a\n>     - b\n> ```'
    expect(format(code, 'quote')).toBe(quoted)
    expect(format(quoted, 'quote')).toBe(code)
    expect(format(quoted, 'text')).toBe(code)
  })
})

describe('the block type of a line', () => {
  const format = (marked: string, kind: Format) => {
    const state = editorState(marked)
    return show(state.update(formatSelection(state, kind)).state)
  }

  it('changes behind the marks of the quote around it', () => {
    expect(format('> - a‸', 'task')).toBe('> - [ ] a‸')
    expect(format('> - a‸', 'h2')).toBe('> ## a‸')
    expect(format('> - a‸', 'text')).toBe('> a‸')
    expect(format('> - a‸', 'quote')).toBe('- a‸')
    expect(format('> > a‸', 'bullet')).toBe('> - a‸')
    expect(currentBlock(editorState('> - a‸'))).toBe('bullet')
  })
  it('is one with the line below an underlined heading', () => {
    expect(currentBlock(editorState('On‸e\n==='))).toBe('h1')
    expect(format('On‸e\n===', 'h2')).toBe('## On‸e')
    expect(format('One\n--‸-', 'text')).toBe('One‸')
    expect(format('‸One\n---\n\ntwo‸', 'bullet')).toBe('- ‸One\n\n- two‸')
    expect(format('‸One\n===\n\n# two‸', 'h1')).toBe('‸One\n\ntwo‸')
    // It has the type already.
    expect(format('‸One\n===\n\ntwo‸', 'h1')).toBe('‸One\n===\n\n# two‸')
    expect(format('> On‸e\n> ===', 'h3')).toBe('> ### On‸e')
    expect(format('On‸e\n===', 'quote')).toBe('> On‸e')
    // Without what is around it, it is still a heading.
    expect(format('> On‸e\n> ===', 'quote')).toBe('On‸e\n===')
    expect(format('- On‸e\n  ===', 'text')).toBe('On‸e\n===')
  })

  it('stays inside a callout, except for text', () => {
    const callout = '> [!NOTE] T\n> one\n> two‸\n> three'
    expect(format(callout, 'bullet')).toBe(callout.replace('two', '- two'))
    expect(format(callout, 'h2')).toBe(callout.replace('two', '## two'))
    expect(format(callout, 'text')).toBe(callout.replace('> two', 'two'))
    expect(format('‸> [!NOTE] T\n> a\n> b‸', 'number')).toBe('‸> [!NOTE] T\n> 1. a\n> 2. b‸')
    expect(format('> [!NOTE] T\n> - a‸', 'text')).toBe('> [!NOTE] T\n> a‸')
  })
  it('leaves a plain quote', () => {
    expect(format('> one\n> two‸\n> three', 'bullet')).toBe('> one\n- two‸\n> three')
    expect(format('> one\n> two‸\n> three', 'text')).toBe('> one\n\ntwo‸\n> three')
  })
  it('is text that the item above does not go on with', () => {
    expect(format('- a\n- b‸\n- c', 'text')).toBe('- a\n\nb‸\n- c')
    expect(format('1. a\n2. b‸\n3. c', 'text')).toBe('1. a\n\nb‸\n\n3. c')
    expect(format('> - a\n> - b‸', 'bullet')).toBe('> - a\n>\n> b‸')
  })
  it('takes what is below an item along', () => {
    expect(format('- a‸\n    - b', 'h2')).toBe('## a‸\n- b')
    expect(format('- a‸\n  more\n  - b', 'text')).toBe('a‸\nmore\n- b')
    expect(format('- a‸\n  - b', 'number')).toBe('1. a‸\n   - b')
    expect(format('> - a‸\n>   - b', 'h2')).toBe('> ## a‸\n> - b')
    expect(format('‸- a\n  - b\n- c‸', 'number')).toBe('‸1. a\n   1. b\n2. c‸')
  })
})

describe('a style over several blocks', () => {
  const format = (marked: string, kind: Format = 'bold', source = false) => {
    const state = editorState(marked, { source })
    return state.update(formatSelection(state, kind)).state
  }

  it.each([
    ['- ‸one\n‸- two', '- **‸one‸**\n- two'],
    ['- ‸one\n- two\n‸- three', '- **‸one**\n- **two‸**\n- three'],
    ['a ‸b\n\nc‸ d', 'a **‸b**\n\n**c‸** d'],
    ['‸# One #\n\nTwo\n===\n\nthree‸', '# **‸One** #\n\n**Two**\n===\n\n**three‸**'],
    ['‸one\n\n- [ ] two\n  1. three‸', '**‸one**\n\n- [ ] **two**\n  1. **three‸**'],
    ['‸one\n\n> [!NOTE] two\n\n[^1]: three four‸', '**‸one**\n\n> [!NOTE] **two**\n\n[^1]: **three four‸**'],
    ['‸one\n\n![[a.png]]\n\n```\ncode\n```\ntwo‸', '**‸one**\n\n![[a.png]]\n\n```\ncode\n```\n**two‸**'],
    ['‸one\ntwo‸', '**‸one\ntwo‸**'],
  ])('marks the text of each in %j', (before, after) => {
    expect(show(format(before))).toBe(after)
  })

  it.each([
    ['**a ‸b** c‸ d', '*‸**a b** c‸* d'],
    ['a ‸b *c `d‸e` f* g', 'a *‸b *c `de` f*‸* g'],
    ['a [[b‸c]] d‸ e', 'a *‸[[bc]] d‸* e'],
    ['a ‸b #c‸d', 'a *‸b #cd‸*'],
    ['a [b ‸c‸ d](e)', 'a [b *‸c‸* d](e)'],
    ['| a **b‸c** d‸ |\n| --- |', '| a *‸**bc** d‸* |\n| --- |'],
  ])('takes in all of what other marks are for in %j', (before, after) => {
    expect(show(format(before, 'italic', true))).toBe(after)
  })

  it('can take code off a part of it', () => {
    expect(show(format('`a ‸b‸ c`', 'code'))).toBe('`a` ‸b‸ `c`')
  })

  it('leaves the markers of the blocks alone in Source too', () => {
    expect(show(format('‸- one\n- two‸', 'italic', true))).toBe('- *‸one*\n- *two‸*')
    expect(show(format('‸- one\n- two‸', 'link', true))).toBe('- [‸one](https://)\n- [two‸](https://)')
  })

  it('goes away only when all of the text has it', () => {
    const some = editorState('- **‸one**\n- two‸')
    expect(activeFormats(some)).toEqual([])
    const all = some.update(formatSelection(some, 'bold')).state
    expect(show(all)).toBe('- ‸**one**\n- **two‸**')
    expect(activeFormats(all)).toEqual(['bold'])
    expect(show(all.update(formatSelection(all, 'bold')).state)).toBe('- ‸one\n- two‸')
  })

  it.each([
    ['a table', '| a |\n| - |\n| b |'],
    ['code', '```\na\n```'],
    ['an equation', '$$\nx\n$$'],
    ['a rule', '---'],
    ['code and a table', '```\na\n```\n\n| a |\n| - |'],
  ])('does not go around %s', (_, block) => {
    for (const text of [block, `\n${block}\n`]) {
      const state = editorState(`‸${text}‸`)
      expect(activeFormats(state)).toEqual([])
      expect(state.update(formatSelection(state, 'bold')).state.sliceDoc()).toBe(text)
    }
  })
  it('marks some text of a cell or of code', () => {
    const bold = (marked: string) => {
      const state = editorState(marked)
      return state.update(formatSelection(state, 'bold')).state.sliceDoc()
    }
    expect(bold('| ‸a‸ b |\n| - |')).toBe('| **a** b |\n| - |')
    expect(bold('| ‸a | b‸ |\n| - | - |')).toBe('| a | b |\n| - | - |')
    expect(bold('```\n‸a‸ b\n```')).toBe('```\n**a** b\n```')
  })
  it('leaves a selected line break out', () => {
    expect(show(format('- one‸\n‸- two'))).toBe('- one‸\n‸- two')
    expect(show(format('> ‸one\n> ‸two'))).toBe('> **‸one‸**\n> two')
    expect(show(format('> one‸\n> two‸'))).toBe('> one\n> **‸two‸**')
    expect(show(format('> one‸\n> ‸two'))).toBe('> one‸\n> ‸two')
    expect(show(format('- one‸\n‸- two', 'link'))).toBe('- one‸\n‸- two')
  })
})

describe('formatted editing', () => {
  it('keeps task, heading, emphasis and link syntax concealed across a selection', () => {
    const text = '# Title\n\n- [ ] **write** [here](https://example.org)'
    const state = editor(text, 0, text.length)
    expect(visible(state)).toBe('Title\n\nwrite here')
  })

  it('defers an empty style until typing and continues across spaces without exposing asterisks', () => {
    let state = editor('')
    state = state.update(formatSelection(state, 'bold')).state
    expect(state.sliceDoc()).toBe('')
    for (const ch of 'one two') {
      state = state.update(state.replaceSelection(ch), { userEvent: 'input.type' }).state
      expect(visible(state)).not.toContain('*')
    }
    state = state.update(formatSelection(state, 'bold')).state
    state = state.update(state.replaceSelection('!'), { userEvent: 'input.type' }).state
    expect(state.sliceDoc()).toBe('**one two**!')
  })

  it('toggles off only the selected words of a formatted run', () => {
    const state = editor('**one two three**', 6, 9)
    const plain = state.update(formatSelection(state, 'bold')).state
    expect(plain.sliceDoc()).toBe('**one** two **three**')
    expect(plain.sliceDoc(plain.selection.main.from, plain.selection.main.to)).toBe('two')
  })

  it('makes one of two parts with the same format that meet', () => {
    const over = (text: string) => show(typeAt(editorState(text), '', 'delete.selection'))
    expect(show(backspace(editorState('**a** ‸**b**')))).toBe('**a‸b**')
    expect(show(backspace(editorState('**a**\n‸**b**')))).toBe('**a‸b**')
    expect(show(backspace(editorState('***a*** ‸***b***')))).toBe('***a‸b***')
    expect(over('~~a‸b~~ c ~~d‸e~~')).toBe('~~a‸e~~')
    expect(show(backspace(editorState('**a** ‸*b*')))).toBe('**a**‸*b*')
    expect(show(backspace(editorState('[a](u) ‸[b](u)')))).toBe('[a](u)‸[b](u)')
    const bold = (text: string) => {
      const state = editorState(text)
      return state.update(formatSelection(state, 'bold')).state
    }
    expect(show(bold('‸a‸**b** c'))).toBe('**‸a‸b** c')
    expect(show(bold('**a**‸b‸ c'))).toBe('**a‸b‸** c')
    expect(show(bold('‸a**b**c‸'))).toBe('**‸abc‸**')
    // A style that is chosen for what is typed next.
    expect(show(type(bold('**a**‸'), 'b'))).toBe('**ab‸**')
    expect(show(type(bold('‸**b**'), 'a'))).toBe('**a‸b**')
  })

  it('leaves the space outside when a part of a format is deleted or written over', () => {
    const over = (text: string, insert = '') =>
      show(typeAt(editorState(text), insert, insert ? 'input.type' : 'delete.selection'))
    expect(over('‸**one‸ two**')).toBe('‸ **two**')
    expect(over('**one ‸two**‸')).toBe('**one** ‸')
    expect(over('‸**one‸ two**', 'x')).toBe('x‸ **two**')
    // All formats that end or start there.
    expect(over('***one ‸two‸***')).toBe('***one*** ‸')
    expect(over('**one *‸two‸***')).toBe('**one** ‸')
    expect(over('***‸one‸ two***')).toBe('‸ ***two***')
    // A space takes the place of the text.
    expect(over('**on‸e‸**', ' ')).toBe('**on** ‸')
    expect(over('a**‸b‸**c', ' ')).toBe('a ‸c')
  })

  it('backspaces over a whole grapheme at the far side of an invisible link destination', () => {
    const text = '[see e\u0301](https://example.org)'
    const state = editor(text, text.length)
    const edited = state.update({
      changes: { from: text.indexOf(']'), to: text.length },
      userEvent: 'delete.backward',
    }).state
    expect(edited.sliceDoc()).toBe('[see](https://example.org) ')
    expect(visible(edited)).toBe('see ')
  })

  it.each([
    ['**word**', 2, 6, ''],
    ['***word***', 3, 7, ''],
    ['**one two**', 6, 9, '**one** '],
    ['**one two**', 2, 5, ' **two**'],
    ['**bold** and [link](url)', 4, 16, '**bo**[nk](url)'],
  ] as const)('preserves valid wrappers after deleting part of %s', (text, anchor, head, expected) => {
    const state = editor(text, anchor, head)
    const edited = state.update(state.replaceSelection(''), { userEvent: 'delete.selection' }).state
    expect(edited.sliceDoc()).toBe(expected)
  })

  it('keeps the marks when typing over a selection that crosses them', () => {
    expect(show(type(editor('**bold** and [link](url)', 4, 16), 'x'))).toBe('**bo**x‸[nk](url)')
  })

  it('keeps a selected diagram collapsed until explicitly opened, maps its source, and closes on exit', () => {
    const text = 'Intro\n```mermaid\ngraph TD\nA-->B\n```\nEnd'
    let state = editor(text, 0, text.length)
    expect(visible(state)).toBe('Intro\n\nEnd')
    const anchor = text.indexOf('A-->')
    state = state.update({ selection: { anchor }, effects: revealBlock.of(anchor) }).state
    expect(visible(state)).toContain('graph TD\nA-->B')
    state = state.update({ changes: { from: 0, insert: 'New paragraph\n' } }).state
    expect(visible(state)).toContain('graph TD\nA-->B')
    state = state.update({ selection: { anchor: 0 }, userEvent: 'select.pointer' }).state
    expect(visible(state)).toBe('New paragraph\nIntro\n\nEnd')
  })
})
