// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { openNote } from './testNote'
import { blockMenus } from './widgets'

async function openBlock(text: string) {
  const { view } = await openNote(text)
  return { view, block: view.contentDOM.querySelector<HTMLElement>('.folio-rendered')! }
}
describe('a table that got shorter without being drawn again', () => {
  const source = '| Name | N |\n| --- | --- |\n| a long name | 1 |'
  const shorter = source.replace('a long name', 'x')
  async function shorten() {
    const note = await openBlock(`before\n\n${source}\n\nafter`)
    const cell = note.block.querySelector('table')!.rows[1].cells[0]
    cell.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    const field = note.block.querySelector('textarea')!
    field.value = 'x'
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(note.view.state.doc.toString()).toBe(`before\n\n${shorter}\n\nafter`)
    expect(note.block.isConnected).toBe(true)
    return { ...note, cell }
  }

  it('offers its own text in the menu', async () => {
    const { block, cell } = await shorten()
    const menu = blockMenus.get(block)!(cell)
    expect(menu.range.quote).toBe(shorter)
    expect(menu.block.quote).toBe(shorter)
  })

  it('takes the caret from a click beside it', async () => {
    const { view, block } = await shorten()
    block.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 500 }))
    expect(view.state.selection.main.head).toBe('before\n\n'.length + shorter.length)
  })
})
