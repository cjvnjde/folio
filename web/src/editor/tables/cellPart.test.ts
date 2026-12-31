// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { expect, it, vi } from 'vitest'
import { renderPart } from '../render/renderPart'
import { openNote } from '../testing/testNote'

vi.mock('../render/renderPart', () => ({ renderPart: vi.fn(async () => {}) }))

/** Opens the only cell of a table, with the caret at the end. */
async function openCell(markdown: string) {
  const { view } = await openNote(`| A |\n| --- |\n| ${markdown} |\n\nafter`)
  const cell = view.contentDOM.querySelector('table')!.rows[1].cells[0]
  cell.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  const field = cell.querySelector<HTMLElement>('.fr-cell-editor .cm-content')!
  const editor = EditorView.findFromDOM(field)!
  editor.dispatch({ selection: { anchor: editor.state.doc.length } })
  return { view, editor }
}

it.each([
  ['![[a.mp3]] words', ' words'],
  // The text after a picture starts a new line.
  ['![[a.png]] words', 'words'],
])('shows the text behind a file as the closed cell does: %s', async (markdown, text) => {
  const { editor } = await openCell(markdown)
  expect([...editor.contentDOM.querySelectorAll('.folio-cell-part')]).toHaveLength(1)
  expect(editor.contentDOM.querySelector('.cm-line')!.lastChild!.textContent).toBe(text)
})

it('ends what a file needs together with it, also after the text around it got a format', async () => {
  const { editor } = await openCell('')
  // Close to the edge of what changes, CodeMirror keeps the element for the next widget.
  editor.dispatch({ changes: { from: 0, insert: 'a ![[a.mp3]] b' }, selection: { anchor: 14 } })
  const player = editor.contentDOM.querySelector('.folio-cell-part')
  const signal = vi.mocked(renderPart).mock.lastCall![3]
  editor.dispatch({
    changes: [
      { from: 0, insert: '**' },
      { from: 14, insert: '**' },
    ],
    selection: { anchor: 18 },
  })
  expect(editor.contentDOM.querySelector('.folio-cell-part')).toBe(player)
  expect(signal.aborted).toBe(false)
  editor.dispatch({ changes: { from: 0, to: editor.state.doc.length } })
  expect(signal.aborted).toBe(true)
})
