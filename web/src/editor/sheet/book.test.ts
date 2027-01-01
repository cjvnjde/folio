import { Model } from '@ironcalc/wasm'
import { afterEach, expect, it, vi } from 'vitest'
import { Book } from './book'
import { valuesOf } from './imports'
import { openModel } from './openModel'
import { emptySheet, parseSheet, printSheet, type SheetFile, type Tab } from './sheetFile'
import { dateText, nextDates, nextTexts, timeOf } from './times'
import './testEngine'

const tab = (rest: Partial<Tab> = {}): Tab => ({ id: 'one', name: 'Sheet1', ...rest })
const fileOf = (...tabs: Tab[]) => printSheet({ ...emptySheet(), tabs })
const open: Book[] = []
function book(text: string, isEditing = () => false) {
  const watcher = { changed: vi.fn(), looked: vi.fn(), refresh: vi.fn(), follow: vi.fn(), isEditing }
  const one = new Book(text, watcher)
  open.push(one)
  return { book: one, live: one.live, watcher, file: () => parseSheet(one.text()) }
}
const cells = (file: SheetFile) => file.tabs[0].cells
afterEach(() => open.splice(0).forEach((one) => one.free()))

it('tells about changes, and not about looking around', () => {
  const { live, watcher, file } = book(fileOf(tab({ cells: { A1: 2 } })))
  live.setSelectedCell(3, 3)
  live.onArrowDown()
  live.setWindowHeight(300)
  live.getCellContent(0, 1, 1)
  expect(watcher.changed).not.toHaveBeenCalled()
  expect(watcher.looked).toHaveBeenCalledTimes(2)
  // The file can have another order or other spaces than Folio would write.
  const typed = '{"version":1,"type":"folio-sheet","tabs":[{"name":"Trip","id":"a"}]}'
  expect(book(typed).book.text()).toBe(typed)
  live.setUserInput(0, 1, 2, '=A1*2')
  expect(watcher.changed).toHaveBeenCalledTimes(1)
  expect(cells(file())).toEqual({ A1: 2, B1: '=A1*2' })
})

it('undoes what the assistant wrote like what was typed', () => {
  const { book: one, live, file } = book(fileOf(tab({ cells: { A1: 1 } })))
  live.setUserInput(0, 1, 1, '2')
  live.setSelectedCell(4, 2)
  one.edit((text) => text.replace('"A1": 2', '"A1": 3,\n        "A2": "=A1+1"'))
  expect(live.getFormattedCellValue(0, 2, 1)).toBe('4')
  expect(live.getSelectedView()).toMatchObject({ row: 4, column: 2 })
  live.setUserInput(0, 1, 1, '5')
  const seen = [cells(file())]
  while (live.canUndo()) {
    live.undo()
    seen.push(cells(file()))
  }
  expect(seen).toEqual([{ A1: 5, A2: '=A1+1' }, { A1: 3, A2: '=A1+1' }, { A1: 2 }, { A1: 1 }])
  while (live.canRedo()) live.redo()
  expect(cells(file())).toEqual(seen[0])
  live.undo()
  live.undo()
  // Another way from here on.
  live.setUserInput(0, 1, 1, '9')
  expect(live.canRedo()).toBe(false)
})

it('shows what another device wrote, but not below the cell that someone types into', async () => {
  let isEditing = true
  const { book: one, live, file, watcher } = book(fileOf(tab({ cells: { A1: 1 } })), () => isEditing)
  const other = fileOf(tab({ cells: { A1: 1, B1: 'Other' } }))
  one.show(other)
  expect(live.getCellContent(0, 1, 2)).toBe('')
  expect(one.text()).toBe(other)
  isEditing = false
  live.setUserInput(0, 1, 1, '7')
  expect(cells(file())).toEqual({ A1: 7, B1: 'Other' })
  live.undo()
  expect(live.canUndo()).toBe(false)
  isEditing = true
  one.show(fileOf(tab({ cells: { A1: 8 } })))
  isEditing = false
  // Someone leaves the cell as it was.
  live.onArrowDown()
  await vi.waitFor(() => expect(live.getCellContent(0, 1, 1)).toBe('8'))
  expect(watcher.changed).toHaveBeenCalledTimes(2)
})

it('gives a tab another layout when its rows move, also by undoing that', () => {
  const { live, file } = book(fileOf(tab({ cells: { A1: 1, A2: 2 } })))
  live.setUserInput(0, 1, 2, 'x')
  expect(file().tabs[0].layout).toBeUndefined()
  const seen = new Set<string | undefined>()
  for (const step of ['insertRows', 'undo', 'redo'] as const) {
    if (step === 'insertRows') live.insertRows(0, 1, 1)
    else live[step]()
    seen.add(file().tabs[0].layout)
  }
  expect(seen).not.toContain(undefined)
  expect(seen.size).toBe(3)
})

it('keeps the look of whole rows below the first thousand', () => {
  const { live, file } = book(fileOf(tab()))
  live.setSelectedCell(2000, 1)
  live.setSelectedRange(2000, 1, 2000, 16384)
  live.updateRangeStyle({ sheet: 0, row: 2000, column: 1, width: 16384, height: 1 }, 'font.b', 'true')
  expect(file().tabs[0].looks).toEqual({ '2000:2000': { bold: true } })
})

const november = { A1: '2026-11-17' }
const short = { A1: { format: 'd mmm' } }
it('edits and copies a date with its year', () => {
  for (const locale of ['en', 'en-GB', 'de', 'fr', 'es', 'it']) {
    const text = printSheet({ ...emptySheet(locale), tabs: [tab({ cells: november, looks: short })] })
    const { live, file } = book(text)
    expect(live.getFormattedCellValue(0, 1, 1)).not.toContain('2026')
    const content = live.getCellContent(0, 1, 1)
    expect(content).toContain('2026')
    live.setUserInput(0, 1, 1, content)
    const { range, data } = live.copyToClipboard()
    live.setSelectedCell(3, 2)
    live.pasteFromClipboard(0, range, data, false)
    expect([locale, cells(file())]).toEqual([locale, { A1: '2026-11-17', B3: '2026-11-17' }])
    expect(file().tabs[0].looks?.B3).toEqual({ format: 'd mmm' })
  }
})

it('fills dates as Google Sheets does, as one step', () => {
  const dates = {
    A1: '2026-11-17',
    A2: '2026-11-24',
    B1: '2026-01-31',
    B2: '2026-02-28',
    C1: 1,
    C2: 2,
    D1: 'Paid',
  }
  const { live, file } = book(fileOf(tab({ cells: dates, looks: { 'A1:A2': { format: 'd mmm' } } })))
  live.autoFillRows({ sheet: 0, row: 1, column: 1, width: 4, height: 2 }, 4)
  expect(cells(file())).toEqual({
    ...dates,
    A3: '2026-12-01',
    A4: '2026-12-08',
    B3: '2026-03-31',
    B4: '2026-04-30',
    C3: 3,
    C4: 4,
    D3: 'Paid',
  })
  expect(file().tabs[0].looks).toEqual({ 'A1:A4': { format: 'd mmm' } })
  live.undo()
  expect(cells(file())).toEqual(dates)
  live.autoFillColumns({ sheet: 0, row: 1, column: 1, width: 1, height: 1 }, 3)
  expect(cells(file())).toMatchObject({ A1: '2026-11-17', B1: '2026-11-18', C1: '2026-11-19' })
})

it('goes on with dates', () => {
  const next = (...dates: number[]) => [2, 3, -1].map(nextDates(dates))
  expect(next(100, 107)).toEqual([114, 121, 93])
  // Without a pattern they start again.
  expect([3, 4, -1].map(nextDates([100, 107, 109]))).toEqual([100, 107, 109])
  expect(nextDates([0.5])(2)).toBeCloseTo(0.5 + 2 / 24)
})

it('stays at its place while a fill or a move makes another version', () => {
  const { live, file } = book(
    fileOf(tab(), tab({ id: 'two', name: 'Two', cells: { A30: '2027-01-04', A31: '2027-01-11' } })),
  )
  live.setSelectedSheet(1)
  live.setTopLeftVisibleCell(20, 1)
  live.setSelectedCell(30, 1)
  live.setSelectedRange(30, 1, 31, 1)
  const view = live.getSelectedView()
  live.autoFillRows({ sheet: 1, row: 30, column: 1, width: 1, height: 2 }, 33)
  expect(live.getSelectedView()).toEqual(view)
  expect(file().tabs[1].cells).toMatchObject({ A32: '2027-01-18', A33: '2027-01-25' })
  live.undo()
  expect(live.getSelectedView()).toEqual(view)
})

it('counts on after a single text', () => {
  const start = { A1: 'Lesson 09', B1: 'Monday', C1: 'Paid', D1: '="Lesson 1"', E1: 7 }
  const { live, file } = book(fileOf(tab({ cells: start })))
  live.autoFillRows({ sheet: 0, row: 1, column: 1, width: 5, height: 1 }, 3)
  expect(cells(file())).toMatchObject({
    A2: 'Lesson 10',
    B2: 'Tuesday',
    C2: 'Paid',
    D2: '="Lesson 1"',
    E2: 7,
  })
  expect(cells(file())).toMatchObject({ A3: 'Lesson 11', B3: 'Wednesday', C3: 'Paid', E3: 7 })
  live.undo()
  expect(cells(file())).toEqual(start)
  const next = (text: string, locale = 'en') => [1, -1].map((at) => nextTexts(text, locale)?.(at))
  expect(next('SUN')).toEqual(['MON', 'SAT'])
  expect(next('dezember', 'de')).toEqual(['januar', 'november'])
  expect(next('Jan', 'de')).toEqual(['Feb', 'Dez'])
  expect(next('Part 2 of 3')).toEqual(['Part 2 of 4', 'Part 2 of 2'])
  for (const text of ['Paid', '3 days', '7', '']) expect(nextTexts(text, 'en')).toBeUndefined()
})

it('reads times, which the engine takes for text', () => {
  expect(timeOf('14:30', 'en')).toEqual({ number: 14.5 / 24, format: 'hh:mm' })
  expect(timeOf('2:30 pm', 'en')).toEqual({ number: 14.5 / 24, format: 'h:mm AM/PM' })
  expect(timeOf('17.11.2026 06:00:30', 'de')).toEqual({
    number: 46343 + (6 * 3600 + 30) / 86400,
    format: 'yyyy-mm-dd hh:mm:ss',
  })
  for (const text of ['25:00', '14:60', 'at 14:30', '13:00 pm', '=A1'])
    expect(timeOf(text, 'en')).toBeUndefined()
  expect(dateText(46343 + 0.25, 'en')).toBe('11/17/2026 06:00')
  expect(dateText(1.23456789, 'de')).toBe('1,23456789')

  const { live, file } = book(fileOf(tab()))
  live.setSelectedCell(5, 5)
  live.setUserInput(0, 1, 1, '14:30')
  expect(live.getSelectedView()).toMatchObject({ row: 5, column: 5 })
  expect(live.getFormattedCellValue(0, 1, 1)).toBe('14:30')
  live.setUserInput(0, 1, 1, live.getCellContent(0, 1, 1))
  live.setUserInput(0, 2, 1, '=ROUND(A1*24,1)&""')
  expect(live.getFormattedCellValue(0, 2, 1)).toBe('14.5')
  expect(cells(file())?.A1).toBe('14:30')
  live.undo()
  live.undo()
  live.undo()
  expect(live.canUndo()).toBe(false)
  expect(cells(file())).toBeUndefined()
})

it('makes a link of a note that someone types', () => {
  const { live, file, watcher } = book(fileOf(tab()))
  live.setUserInput(0, 1, 1, '[[Trips/Kyoto]]')
  live.setUserInput(0, 2, 1, '[[receipt.pdf|Receipt]]')
  expect(cells(file())).toEqual({ A1: 'Kyoto', A2: 'Receipt' })
  expect(file().tabs[0].links).toEqual({ A1: '[[Trips/Kyoto]]', A2: '[[receipt.pdf]]' })
  // The component shows the name, and follows a link as it does for a place in the sheet.
  const links = live.getLinks(0) as unknown as { target: string; location: string }[]
  expect(links.map(({ target }) => target)).toEqual(['Kyoto', 'receipt.pdf'])
  links[0].location.lastIndexOf('!')
  expect(watcher.follow.mock.calls).toEqual([['[[Trips/Kyoto]]']])
  live.undo()
  expect(cells(file())).toEqual({ A1: 'Kyoto' })
})

it('goes to a place, and says which one is selected', () => {
  const { book: one } = book(
    fileOf(tab({ cells: { B2: 1.5, C2: 'x' } }), tab({ id: 'two', name: "Bob's plan" })),
  )
  expect(one.goTo("'Bob''s plan'!B2:C3")).toBe(true)
  expect(one.place).toBe("'Bob''s plan'!B2:C3")
  expect(one.goTo('Sheet9!A1')).toBe(false)
  expect(one.goTo('B2:C3')).toBe(true)
  expect([one.place, one.selected]).toEqual(['Sheet1!B2:C3', '1.5\tx'])
})

it('uses cells of another file without anything of them in this one', () => {
  const other = openModel(parseSheet(fileOf(tab({ name: 'Plan', cells: { A1: 40, A2: 2 } }))))
  const formula = '=SUM(IMPORTRANGE("Budget.sheet","Plan!A1:A2"))'
  const { book: one, live, file, watcher } = book(fileOf(tab()))
  live.setUserInput(0, 1, 1, formula)
  expect([...one.files()]).toEqual(['Budget.sheet'])
  const changes = watcher.changed.mock.calls.length
  one.setImported(new Map([['Budget.sheet', valuesOf(other)]]))
  other.free()
  expect(live.getFormattedCellValue(0, 1, 1)).toBe('42')
  expect(watcher.changed).toHaveBeenCalledTimes(changes)
  expect(live.getWorksheetsProperties().map(({ name }) => name)).toEqual(['Sheet1'])
  live.newSheet()
  expect(live.getWorksheetsProperties().map(({ name }) => name)).toEqual(['Sheet1', 'Sheet2'])
  live.setUserInput(1, 1, 1, '=Sheet1!A1+1')
  expect(live.getFormattedCellValue(1, 1, 1)).toBe('43')
  expect(file().tabs.map(({ name }) => name)).toEqual(['Sheet1', 'Sheet2'])
  live.undo()
  live.undo()
  live.redo()
  expect(file().tabs).toHaveLength(2)
  live.undo()
  live.undo()
  expect(live.canUndo()).toBe(false)
  expect(one.files().size).toBe(0)
})

it('has every method of the engine', () => {
  const { live } = book(fileOf(tab()))
  for (const name of Object.getOwnPropertyNames(Model.prototype)) expect(live).toHaveProperty(name)
})

it('names and formulas follow rows that move, in one step to undo', () => {
  const names = [{ name: 'price', formula: 'Sheet1!$B$2', hidden: false, comment: '' }]
  const text = printSheet({
    ...emptySheet(),
    names,
    tabs: [tab({ layout: 'first', cells: { B2: 5, C2: '=price*2' } })],
  })
  const { live, file } = book(text)
  live.insertRows(0, 1, 2)
  expect(file().names).toEqual([{ ...names[0], formula: 'Sheet1!$B$4' }])
  expect(cells(file())).toEqual({ B4: 5, C4: '=price*2' })
  expect(file().tabs[0].layout).not.toBe('first')
  expect(live.getFormattedCellValue(0, 4, 3)).toBe('10')
  live.undo()
  expect(file()).toEqual(parseSheet(text))
  live.redo()
  live.deleteColumns(0, 1, 1)
  expect(file().names).toMatchObject([{ formula: 'Sheet1!$A$4' }])
  expect(file().tabs).toHaveLength(1)
})
