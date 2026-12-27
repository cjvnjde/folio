import { expect, it, vi } from 'vitest'
import { addRow, setCell } from './csv'
import { TableFile } from './tableFile'

/** A vault with one file, which answers when the test lets it. */
function vault(text: string) {
  const file = { text, onError: vi.fn(), answer: Promise.resolve() }
  const table = new TableFile(text, {
    tabs: false,
    save: async (change) => {
      await file.answer
      file.text = change(file.text)
    },
    onError: file.onError,
  })
  return { file, table }
}
const saved = () => new Promise((resolve) => setTimeout(resolve))

it('shows a change at once and saves it', async () => {
  const { file, table } = vault('a,b\n1,2\n')
  table.change(setCell(table.table, 1, 1, '3'))
  table.change(addRow(table.table, 2))
  table.change(setCell(table.table, 2, 0, 'x'))
  expect(table.table.text).toBe('a,b\n1,3\nx,\n')
  expect(file.text).toBe('a,b\n1,2\n')
  await saved()
  expect(file.text).toBe('a,b\n1,3\nx,\n')
})

it('undoes and repeats changes', async () => {
  const { file, table } = vault('a,b\n1,2\n')
  table.change(setCell(table.table, 1, 0, 'one, two'))
  table.change(addRow(table.table, 2))
  table.undo()
  table.undo()
  table.undo()
  expect(table.table.text).toBe('a,b\n1,2\n')
  table.redo()
  expect(table.table.text).toBe('a,b\n"one, two",2\n')
  // Something new ends what could be repeated.
  table.change(setCell(table.table, 1, 1, '5'))
  table.redo()
  await saved()
  expect(file.text).toBe('a,b\n"one, two",5\n')
})

it('says whether there is something to undo or to repeat', () => {
  const { table } = vault('a,b\n1,2\n')
  const seen: string[] = []
  table.subscribe(() => seen.push(`${table.canUndo} ${table.canRedo}`))
  table.change(setCell(table.table, 1, 1, '3'))
  table.undo()
  table.redo()
  expect(seen).toEqual(['true false', 'false true', 'true false'])
})

it('takes a change of the assistant as one step to undo', async () => {
  const { file, table } = vault('a,b\n1,2\n')
  await table.replace(() => 'a,b,sum\n1,5,6\n')
  expect(file.text).toBe('a,b,sum\n1,5,6\n')
  await table.replace((text) => text)
  table.undo()
  await saved()
  expect(file.text).toBe('a,b\n1,2\n')
})

it('keeps what someone else changed in another cell', async () => {
  const { file, table } = vault('a,b\n1,2\n3,4\n')
  file.text = 'a,b\nfirst,2\n3,4\n'
  table.change(setCell(table.table, 2, 1, '5'))
  await saved()
  expect(file.text).toBe('a,b\nfirst,2\n3,5\n')
  expect(table.table.text).toBe(file.text)
  expect(file.onError).not.toHaveBeenCalled()
})

it('says when the same cell was changed elsewhere, and shows how it is now', async () => {
  const { file, table } = vault('a,b\n1,2\n')
  file.text = 'a,b\n1,9\n'
  table.change(setCell(table.table, 1, 1, '3'))
  await saved()
  expect(file.text).toBe('a,b\n1,9\n')
  expect(table.table.text).toBe('a,b\n1,9\n')
  expect(file.onError).toHaveBeenCalledWith(expect.stringContaining('Your change is not saved'))
})

it('never mixes two values that were typed in one cell at the same time', async () => {
  const { file, table } = vault('a,b\n10,x\n')
  file.text = 'a,b\n100,x\n'
  table.change(setCell(table.table, 1, 0, '20'))
  await saved()
  expect(file.text).toBe('a,b\n100,x\n')
  expect(file.onError).toHaveBeenCalledWith(expect.stringContaining('Your change is not saved'))
})

it('goes back to the file when a change can’t be saved', async () => {
  const { file, table } = vault('a,b\n1,2\n')
  file.answer = Promise.reject(new Error('Storage is full'))
  table.change(setCell(table.table, 1, 1, '3'))
  expect(table.table.text).toBe('a,b\n1,3\n')
  await saved()
  expect(table.table.text).toBe('a,b\n1,2\n')
  expect(file.onError).toHaveBeenCalledWith('Storage is full')
})

it('waits with a new version of the file while someone types or something is being saved', async () => {
  const { file, table } = vault('a,b\n1,2\n')
  const changed = vi.fn()
  table.subscribe(changed)
  table.hold(() => () => {})
  table.show('a,b\n1,7\n')
  expect(changed).not.toHaveBeenCalled()
  table.hold()
  expect(changed).toHaveBeenCalledOnce()
  expect(table.table.text).toBe('a,b\n1,7\n')

  file.text = 'a,b\n1,7\n'
  table.change(setCell(table.table, 1, 0, 'x'))
  // The version before this change.
  table.show('a,b\n1,7\n')
  expect(table.table.text).toBe('a,b\nx,7\n')
  await saved()
  expect(table.table.text).toBe('a,b\nx,7\n')
})
