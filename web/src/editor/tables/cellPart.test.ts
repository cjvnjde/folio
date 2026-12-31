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
