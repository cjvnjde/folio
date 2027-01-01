import { expect, it } from 'vitest'
import { patchSheet } from './patchSheet'
import { emptySheet, parseSheet, printSheet, type SheetFile, type Tab } from './sheetFile'

const fileOf = (tab: Partial<Tab>, more: Partial<SheetFile> = {}) =>
  printSheet({ ...emptySheet(), tabs: [{ id: 'one', name: 'Costs', ...tab }], ...more })

const start: Partial<Tab> = {
  cells: { A1: 'Flight', B1: 1, B2: 2 },
  looks: { 'A1:B1': { bold: true } },
}

it('takes the changes as they are in a sheet that is the same', () => {
  const after = fileOf({ cells: { A1: 'Train' } })
  expect(patchSheet(fileOf(start), fileOf(start), after)).toBe(after)
})

it('adds the changes to what the owner typed meanwhile', () => {
  const now = fileOf({ ...start, cells: { A1: 'Night train', B1: 1, B2: 2, C1: 'mine' }, color: '#ff0000' })
  const after = fileOf(
    {
      ...start,
      cells: { A1: 'Bus', B1: 1, B3: '=B1+B2' },
      looks: { ...start.looks, 'B:B': { format: '0.00' } },
    },
    { names: [{ name: 'fee', formula: 'Costs!$B$1' }] },
  )
  const { tabs, names } = parseSheet(patchSheet(now, fileOf(start), after))
  expect(tabs).toEqual([
    {
      id: 'one',
      name: 'Costs',
      color: '#ff0000',
      cells: { A1: 'Night train', B1: 1, C1: 'mine', B3: '=B1+B2' },
      looks: { 'A1:B1': { bold: true }, 'B:B': { format: '0.00' } },
    },
  ])
  expect(names).toEqual([{ name: 'fee', formula: 'Costs!$B$1' }])
})

it('adds and deletes tabs', () => {
  const two = { id: 'two', name: 'Old' }
  const before = printSheet({ ...emptySheet(), tabs: [{ id: 'one', name: 'Costs' }, two] })
  const now = printSheet({ ...emptySheet(), tabs: [{ id: 'one', name: 'Costs', cells: { A1: 1 } }, two] })
  const after = printSheet({
    ...emptySheet(),
    tabs: [
      { id: 'one', name: 'Costs' },
      { id: 'new', name: 'New' },
    ],
  })
  expect(parseSheet(patchSheet(now, before, after)).tabs).toEqual([
    { id: 'one', name: 'Costs', cells: { A1: 1 } },
    { id: 'new', name: 'New' },
  ])
})

it('changes nothing when the changes do not fit any more', () => {
  const typed = { ...start, cells: { ...start.cells, C1: 'mine' } }
  for (const [now, after] of [
    // Rows moved on one side.
    [
      { ...start, layout: 'moved' },
      { ...start, cells: {} },
    ],
    [typed, { ...start, layout: 'moved' }],
    [
      { ...start, looks: { A1: { bold: true } } },
      { ...start, looks: {} },
    ],
  ])
    expect(() => patchSheet(fileOf(now), fileOf(start), fileOf(after))).toThrow('changed too much')
})
