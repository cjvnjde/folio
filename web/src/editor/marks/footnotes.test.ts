// @vitest-environment jsdom
import { undo } from '@codemirror/commands'
import type { EditorState } from '@codemirror/state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { leaveFields, openText } from '../../lib/leaving'
import { footnoteMarkers } from '../../markdown/footnotes'
import { editFootnote } from './footnoteBox'
import { changeFootnote } from './footnotes'
import { insertBlock } from '../insert/insert'
import { treeTo } from '../text/syntax'
import { openNote } from '../testing/testNote'
import { apply, backspace, del, editorState as editor, show } from '../testing/testState'

const change = (state: EditorState, text: string, label = '1') => {
  const [marker] = footnoteMarkers(treeTo(state, state.doc.length), state.doc, label)
  return apply(state, { changes: changeFootnote(state, marker, text).changes }).doc.toString()
}

describe('changing the text of a footnote', () => {
  it('leaves everything else as it is written', () => {
    expect(change(editor('A[^1]\n\n[^1]:  old text\n[^2]: b‸'), 'new text')).toBe(
      'A[^1]\n\n[^1]:  new text\n[^2]: b',
    )
    expect(change(editor('A[^1]\n\n[^1]: a b\n\tc\n  d‸'), 'a b\nx\nd')).toBe(
      'A[^1]\n\n[^1]: a b\n    x\n  d',
    )
    expect(change(editor('> A[^1]\n>\n> [^1]: a b‸'), 'a b\n\nc')).toBe('> A[^1]\n>\n> [^1]: a b\n>\n>     c')
    expect(change(editor('A[^1]\n\n[^1]:‸'), 'a')).toBe('A[^1]\n\n[^1]: a')
  })
  it('adds a text that is missing', () => {
    expect(change(editor('A[^x]\n\n[^1]: b\n\nEnd‸'), 'new\nline', 'x')).toBe(
      'A[^x]\n\n[^1]: b\n[^x]: new\n    line\n\nEnd',
    )
    expect(change(editor('A[^1]\n‸'), 'new')).toBe('A[^1]\n\n[^1]: new\n')
  })
  it('takes the footnote away without a text', () => {
    expect(change(editor('A[^1] b[^2]\n\n[^1]: a\n[^2]: b‸'), '')).toBe('A b[^2]\n\n[^2]: b')
    expect(change(editor('A[^1] b[^2]\n\n[^1]: a\n[^2]: b‸'), '', '2')).toBe('A[^1] b\n\n[^1]: a')
    expect(change(editor('A[^1]\n\n[^1]: a\n    b\n‸'), '')).toBe('A\n')
    expect(change(editor('A[^1]\n\n[^1]: a\n\nEnd‸'), '')).toBe('A\n\nEnd')
    expect(change(editor('[^1]: a\n\nA[^1]‸'), '')).toBe('\nA')
  })
  it('keeps a text that another number leads to', () => {
    expect(change(editor('A[^1] b[^1]\n\n[^1]: a‸'), '')).toBe('A b[^1]\n\n[^1]: a')
  })
})

describe('deleting the number of a footnote', () => {
  const key = (state: EditorState, from: number, to: number, userEvent = 'delete.backward') =>
    show(apply(state, { changes: { from, to }, userEvent }))
  it('deletes its text in the same step', () => {
    let state = editor('A[^1]‸ b\n\n[^1]: a')
    state = apply(state, { changes: { from: 1, to: 5 }, userEvent: 'delete.backward' })
    expect(show(state)).toBe('A‸ b')
    undo({ state, dispatch: (tr) => (state = tr.state) })
    expect(show(state)).toBe('A[^1]‸ b\n\n[^1]: a')
    expect(key(editor('A‸[^1]\n\n[^1]: word'), 1, 5, 'delete.forward')).toBe('A‸')
    expect(key(editor('A word[^1]‸\n\n[^1]: a'), 2, 10)).toBe('A ‸')
  })
  it('keeps a text that is still in use, and one of a selection that moves', () => {
    expect(key(editor('A[^1]‸ b[^1]\n\n[^1]: a'), 1, 5)).toBe('A‸ b[^1]\n\n[^1]: a')
    expect(key(editor('A‸[^1]‸\n\n[^1]: a'), 1, 5, 'delete.cut')).toBe('A‸\n\n[^1]: a')
  })
  it('only happens to the whole number', () => {
    expect(show(backspace(editor('A[^12]‸\n\n[^12]: a', { source: true })))).toBe('A[^12‸\n\n[^12]: a')
    expect(show(del(editor('A‸b[^1]\n\n[^1]: a')))).toBe('A‸[^1]\n\n[^1]: a')
  })
})

describe('the box of a footnote', () => {
  afterEach(() => vi.restoreAllMocks())
  const wait = () => new Promise((resolve) => setTimeout(resolve))
  const box = () => document.querySelector<HTMLTextAreaElement>('.folio-footnote-box textarea')
  async function open(marked: string, props = {}) {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const note = await openNote(marked.replaceAll('‸', ''), props)
    const [before, middle = '', after] = marked.replaceAll('\r', '').split('‸')
    const head = before.length + (after === undefined ? 0 : middle.length)
    note.view.dispatch({ selection: { anchor: before.length, head } })
    return {
      ...note,
      add: async () => {
        insertBlock(note.view, 'footnote')
        await wait()
      },
      press: async (key: string, text?: string) => {
        if (text !== undefined) box()!.value = text
        box()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
        await wait()
      },
    }
  }

  it.each([
    ['A word ‸', 'A word[^1]\n\n[^1]: new'],
    ['A word ‸ and more', 'A word[^1] and more\n\n[^1]: new'],
    ['A word ‸and more', 'A word[^1] and more\n\n[^1]: new'],
    ['A word‸.\r\n', 'A word[^1].\r\n\r\n[^1]: new\r\n'],
    ['- ‸', '- [^1]\n\n[^1]: new'],
    ['A [link‸](a.md) b', 'A [link](a.md)[^1] b\n\n[^1]: new'],
    ['‸One‸ two[^4]\n\n[^4]: old\n\nEnd', 'One[^5] two[^4]\n\n[^4]: old\n[^5]: new\n\nEnd'],
    ['A\n\n‸', 'A\n\n[^1]\n\n[^1]: new'],
    ['One[^1]\n\n[^1]: old\n\nTwo‸ end', 'One[^1]\n\n[^1]: old\n[^2]: new\n\nTwo[^2] end'],
  ])('adds one to %j', async (marked, result) => {
    const { add, press, text, view } = await open(marked)
    await add()
    expect(document.activeElement).toBe(box())
    expect(text()).toBe(marked.replaceAll('‸', ''))
    await press('Enter', ' new ')
    expect(box()).toBeNull()
    expect(text()).toBe(result)
    const { head } = view.state.selection.main
    expect(view.state.sliceDoc(head - 4, head)).toMatch(/^\[\^\d\]$/)
    undo(view)
    expect(text()).toBe(marked.replaceAll('‸', ''))
  })

  it('shows the number while its text is written, and adds nothing on Escape', async () => {
    const { add, press, text, view } = await open('A word‸ b')
    await add()
    expect(view.contentDOM.textContent).toBe('A word1 b')
    await press('Escape', 'new')
    expect(text()).toBe('A word b')
    expect(view.contentDOM.textContent).toBe('A word b')
    await add()
    await press('Enter', ' ')
    expect(text()).toBe('A word b')
  })
  it('opens with the text on a click, and saves on a click elsewhere', async () => {
    const { text, view } = await open('A[^1] b‸\n\n[^1]: one\n    two')
    view.contentDOM.querySelector<HTMLElement>('[data-footnote]')!.click()
    await wait()
    expect(box()!.value).toBe('one\ntwo')
    box()!.value = 'one\n2'
    box()!.blur()
    await wait()
    expect(box()).toBeNull()
    expect(text()).toBe('A[^1] b\n\n[^1]: one\n    2')
  })
  it('saves when the note is left, and stays open while the page is only out of sight', async () => {
    const { add, text } = await open('A word‸ b')
    await add()
    box()!.value = 'new'
    leaveFields(true)
    expect(box()!.value).toBe('new')
    expect(openText()).toBe('A word[^1] b\n\n[^1]: new')
    expect(text()).toBe('A word b')
    leaveFields()
    expect(openText()).toBeUndefined()
    expect(text()).toBe('A word[^1] b\n\n[^1]: new')
  })

  it('keeps what is written while the note changes elsewhere', async () => {
    const { add, press, sync, text } = await open('A word‸ b')
    await add()
    box()!.value = 'mine'
    sync('First[^1]. A word b\n\n[^1]: theirs')
    await press('Enter')
    expect(text()).toBe('First[^1]. A word[^2] b\n\n[^1]: theirs\n[^2]: mine')
  })
  it('closes when its number goes', async () => {
    const { view, sync } = await open('A[^1] b‸\n\n[^1]: one')
    editFootnote(view, 1)
    await wait()
    sync('A b')
    expect(box()).toBeNull()
  })
  it('is not for code', async () => {
    const { add, text } = await open('```\nco‸de\n```')
    await add()
    expect(box()).toBeNull()
    expect(text()).toBe('```\ncode\n```')
  })
  it('is not for Source, where the text is written in the note', async () => {
    const { add, text, view } = await open('A word‸ b', { source: true })
    await add()
    expect(box()).toBeNull()
    expect(text()).toBe('A word[^1] b\n\n[^1]: ')
    expect(view.state.selection.main.head).toBe(view.state.doc.length)
  })
  it('has the caret where that text goes, also above the number', async () => {
    const { add, text, view } = await open('One[^1]\n\n[^1]: old\n\nTwo‸', { source: true })
    await add()
    expect(text()).toBe('One[^1]\n\n[^1]: old\n[^2]: \n\nTwo[^2]')
    expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe('[^2]: ')
  })
})

it('shows numbers in the text and in front of what they lead to', async () => {
  const { view } = await openNote('A[^1][^x] b\n\n[^1]: word\n[^x]: https://example.com')
  expect([...view.contentDOM.querySelectorAll('.cm-line')].map((line) => line.textContent)).toEqual([
    'A1x b',
    '',
    '1 word',
    'x https://example.com',
  ])
  // Two numbers side by side are not one.
  expect(view.contentDOM.querySelector('.is-next')?.textContent).toBe('x')
  const link = view.contentDOM.querySelector<HTMLElement>('[data-folio-link]')
  expect(link?.dataset.folioLink).toBe('https://example.com')
})
