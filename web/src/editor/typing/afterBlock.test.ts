// @vitest-environment jsdom
import { runScopeHandlers } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { boxEnd } from '../preview/blockCaret'
import { openEditor } from '../testing/testMount'
import { apply, backspace, editorState, show, type } from '../testing/testState'
import { goAfter, isAfter } from './afterBlock'
import { betweenBlocks } from './edges'

const code = '```js\nlet a\n```'
const callout = '> [!NOTE] Title\n> text'
const picture = '![a](a.png)'

// What a click in the margin beside the line with the caret does.
const beside = (marked: string) => {
  const state = editorState(marked)
  const anchor = boxEnd(state, state.doc.lineAt(state.selection.main.head).from)!
  return apply(state, { selection: { anchor }, effects: goAfter.of(anchor), userEvent: 'select.pointer' })
}

/** The note after Enter. */
async function enter(marked: string, after = false) {
  const { from, to } = editorState(marked).selection.main
  const editor = await openEditor(marked.replaceAll('‸', ''))
  const { view } = editor
  await editor.do(() =>
    view.dispatch({ selection: { anchor: from, head: to }, effects: after ? goAfter.of(from) : [] }),
  )
  await editor.do(() => runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'Enter' }), 'editor'))
  const text = show(view.state)
  await editor.close()
  return text
}

describe('a click beside a block that is full of text', () => {
  it('goes after all of the code or callout', () => {
    expect(show(beside('```js\nle‸t a\nlet b\n```\n' + picture))).toBe(
      '```js\nlet a\nlet b\n```‸\n' + picture,
    )
    expect(show(beside(`> [!NOTE] Ti‸tle\n> text\n${code}`))).toBe(`${callout}‸\n${code}`)
    expect(show(beside('> [!NOTE] Title\n> ```js\n> le‸t a\n> ```\n> text'))).toBe(
      '> [!NOTE] Title\n> ```js\n> let a\n> ```\n> text‸',
    )
  })

  it('stays in other text, and in Markdown that shows', () => {
    for (const text of ['up', '> quote', '- item', '```js\nlet a'])
      expect(boxEnd(editorState(text), 0)).toBeNull()
    expect(boxEnd(editorState(callout, { source: true }), 0)).toBeNull()
  })
})

describe('Enter after a block', () => {
  it('adds a line between two blocks that touch', async () => {
    expect(await enter(`${code}‸\n${callout}`, true)).toBe(`${code}\n‸\n${callout}`)
    expect(await enter(`${callout}‸\n${code}`, true)).toBe(`${callout}\n‸\n${code}`)
    expect(await enter(`${code}‸\n${picture}`)).toBe(`${code}\n‸\n${picture}`)
    expect(await enter(`${picture}‸\n${code}`)).toBe(`${picture}\n‸\n${code}`)
  })

  it('still goes on in the callout from its text', async () => {
    expect(await enter(`${callout}‸\n${code}`)).toBe(`${callout}\n> ‸\n${code}`)
  })

  it('leaves a selected picture and goes on below it', async () => {
    expect(await enter(`‸${picture}‸\n${code}`)).toBe(`${picture}\n‸\n${code}`)
    expect(await enter(`${picture} ‸![b](b.png)‸\ndown`)).toBe(`${picture} ![b](b.png)\n‸\ndown`)
    expect(await enter(`- ‸${picture}‸\n- b`)).toBe(`- ${picture}\n- ‸\n- b`)
    expect(await enter(`up ‸${picture}‸ down`)).toBe(`up ${picture}\n‸down`)
    expect(await enter('a ‸word‸ b')).toBe('a \n‸b')
  })
})

describe('the place after a callout', () => {
  it('takes text that is typed or pasted below the callout', () => {
    expect(show(type(beside(`> [!NOTE] Title\n> te‸xt\n${code}`), 'x'))).toBe(`${callout}\n\nx‸\n${code}`)
    expect(show(type(beside('> [!NOTE] Title\n> te‸xt'), 'x\ny', 'input.paste'))).toBe(`${callout}\n\nx\ny‸`)
  })

  it('is left for the end of the text with Backspace and the left arrow', () => {
    const state = beside(`> [!NOTE] Title\n> te‸xt\n${code}`)
    const { head } = state.selection.main
    expect(isAfter(state, head)).toBe(true)
    for (const next of [
      backspace(state),
      apply(state, { selection: { anchor: head - 1 }, userEvent: 'select' }),
    ]) {
      expect(show(next)).toBe(`${callout}‸\n${code}`)
      expect(isAfter(next, head)).toBe(false)
    }
  })
})

describe('the arrow keys between two blocks that touch', () => {
  const stop = (marked: string, down: boolean) => betweenBlocks(editorState(marked), down)

  it('stop after the upper one', () => {
    expect(stop(`\`\`\`js\nlet‸ a\n\`\`\`\n${picture}`, true)).toBe(code.length)
    expect(stop(`\`\`\`js\nlet‸ a\n\`\`\`\n${code}`, true)).toBe(code.length)
    expect(stop(`${picture}\n\`\`\`js\nlet‸ a\n\`\`\``, false)).toBe(picture.length)
  })

  it('go on where the caret has a line of its own', () => {
    expect(stop('```js\nlet‸ a\nlet b\n```\n' + picture, true)).toBeNull()
    expect(stop('```js\nlet‸ a\n```\n\n' + picture, true)).toBeNull()
    expect(stop('```js\nlet‸ a\n```\ntext', true)).toBeNull()
    expect(stop('```js\nlet‸ a\n```', true)).toBeNull()
    expect(stop('text\n```js\nlet‸ a\n```', false)).toBeNull()
  })
})
