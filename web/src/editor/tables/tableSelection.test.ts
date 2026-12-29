// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { expect, it, vi } from 'vitest'
import { openNote } from '../testing/testNote'
import { selectedCells } from './tableSelection'

async function openCell(markdown: string) {
  const { view } = await openNote(`| A |\n| --- |\n| ${markdown} |\n\nafter`)
  const table = view.contentDOM.querySelector('table')!
  await vi.waitUntil(() => !/\$/.test(table.textContent))
  return { view, table, cell: table.rows[1].cells[0] }
}

it('takes the selected text after a line break and after a formula', async () => {
  const { view, table, cell } = await openCell('$a+b$<br>a or b')
  const text = [...cell.childNodes].findLast((node) => node.nodeType === Node.TEXT_NODE)!
  expect(text.textContent).toBe('a or b')
  table.focus()
  window.getSelection()!.setBaseAndExtent(text, 5, text, 6)
  expect(selectedCells(view)!.range.quote).toBe('b')
  window.getSelection()!.setBaseAndExtent(text, 0, text, 1)
  expect(view.state.sliceDoc(0, selectedCells(view)!.selection.head)).toMatch(/<br>a$/)
})

it('puts the caret where a cell with a line break was clicked', async () => {
  const { cell } = await openCell('Fox<br>brown \\| red')
  const text = cell.childNodes[2]
  document.caretPositionFromPoint = () => ({ offsetNode: text, offset: 9 }) as unknown as CaretPosition
  cell.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  const { state } = EditorView.findFromDOM(cell.querySelector<HTMLElement>('.cm-content')!)!
  expect(state.sliceDoc(0, state.selection.main.head)).toBe('Fox<br>brown | r')
})
