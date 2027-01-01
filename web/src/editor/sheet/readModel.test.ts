import './testEngine'
import { Model } from '@ironcalc/wasm'
import { expect, test } from 'vitest'
import { importedFiles, setImported, valuesOf } from './imports'
import { openModel } from './openModel'
import { areaOf, cover, rangeAt, rangeName } from './range'
import { readModel } from './readModel'
import { parseSheet, printSheet, type SheetFile, type Tab } from './sheetFile'

const sheet = (tab: Partial<Tab>, file: Partial<SheetFile> = {}): SheetFile => ({
  type: 'folio-sheet',
  version: 1,
  locale: 'en',
  timezone: 'UTC',
  ...file,
  tabs: [{ id: 'a', name: 'Sheet1', ...tab }],
})
/** What is left of a file after someone opened and saved it. */
function again(file: SheetFile) {
  const model = openModel(file)
  const saved = printSheet(readModel(model, file.tabs))
  model.free()
  return parseSheet(saved)
}
const shown = (model: Model, name: string, sheet = 0) => {
  const { top, left } = rangeAt(name)!
  return model.getFormattedCellValue(sheet, top, left)
}

test('names of ranges', () => {
  for (const name of ['A1', 'XFD1048576', 'A1:C3', 'B:D', '3:5', 'AA10:AB11'])
    expect(rangeName(rangeAt(name)!)).toBe(name)
  expect(rangeAt('$b$2:a1')).toEqual({ top: 1, left: 1, bottom: 2, right: 2 })
  for (const name of ['', 'A', '5', 'A1:B', 'XFE1', 'A1048577', 'A1:B2:C3', 'Sheet1!A1'])
    expect(rangeAt(name)).toBeUndefined()
})

test('covers cells with rectangles', () => {
  const cells: [number, number, string][] = [
    [1, 1, 'x'],
    [1, 2, 'x'],
    [1, 3, 'y'],
    [2, 1, 'x'],
    [2, 2, 'x'],
    [2, 3, 'x'],
    [5, 16384, 'x'],
    [6, 1, 'x'],
  ]
  expect(cover(cells).map(([range, kind]) => rangeName(range) + kind)).toEqual([
    'A1:B2x',
    'C1y',
    'C2x',
    'XFD5x',
    'A6x',
  ])
})

test('a line between two cells belongs to one of them', () => {
  const cells = { A1: 'a', B1: 'b', A2: 'c', B2: 'd' }
  const header = { 'A1:B1': { border: { bottom: 'thin #000000' } } }
  const box = {
    D5: { border: { top: 'thin', left: 'thin' } },
    E5: { border: { top: 'thin', right: 'thin' } },
  }
  const grid = { 'D9:F12': { border: { top: 'thin', right: 'thin', bottom: 'thin', left: 'thin' } } }
  expect(again(sheet({ cells, looks: { ...header, ...box, ...grid } })).tabs[0].looks).toEqual({
    ...header,
    ...box,
    ...grid,
  })
})

test('a file stays the same when nobody changes it', () => {
  const file = sheet(
    {
      layout: 'k3',
      color: '#ff8800',
      grid: false,
      frozenRows: 1,
      frozenColumns: 2,
      columns: { A: 120, 'C:D': 60, F: { size: 200, hidden: true }, G: { hidden: true } },
      rows: { 1: 40, 7: { hidden: true } },
      merged: ['A6:C7'],
      cells: {
        A1: 'Date',
        B1: 'Price',
        C1: "'=not a formula",
        D1: "'25",
        E1: '10 lessons',
        F1: 'two\nlines',
        G1: "'true",
        A2: '2026-11-17',
        B2: 25.5,
        C2: true,
        D2: '=SUM(B2:B3)',
        E2: '=A2+7',
        F2: 1e21,
        G2: '#N/A',
        A3: '2026-11-24',
        B3: -3,
        C3: '=IF(B3>0,"yes","no")',
        E3: '=A3-A2',
        A6: 'merged',
        H8: 12345,
      },
      arrays: { 'J1:J2': '=B2:B3*2' },
      links: { A3: 'assets/receipt 1.pdf', B3: '#Sheet1!A1', H8: 'https://example.com/?a=1' },
      looks: {
        'H:I': { format: '0.00' },
        '5:5': { fill: '#eeeeee' },
        'A1:G1': { bold: true, fill: '[5,0.8]', align: 'center', border: { bottom: 'thin #000000' } },
        A3: { format: 'd mmm', underline: true, color: '[10,0]' },
        'B2:B3': {
          format: '$#,##0.00',
          italic: true,
          strike: true,
          size: 14,
          color: '#ff0000',
          valign: 'top',
          wrap: true,
        },
        E2: { format: 'yyyy-mm-dd' },
        H8: { format: '0%' },
        H9: {},
        'A10:B12': {
          border: { top: 'thin', right: 'medium #ff0000', bottom: 'thin', left: 'medium #ff0000' },
        },
      },
      rules: [
        {
          range: 'B2:B9',
          type: 'CellIs',
          operator: 'GreaterThan',
          formula: '10',
          stop_if_true: false,
          look: { bold: true, fill: '#00ff00' },
        },
        { range: 'A1:A9', type: 'Blanks', stop_if_true: false, look: { color: '#ff0000' } },
      ],
    },
    {
      locale: 'de',
      timezone: 'Europe/Berlin',
      names: [{ name: 'price', formula: 'Sheet1!$B$2', hidden: false, comment: '' }],
    },
  )
  const saved = again(file)
  expect(saved).toEqual(again(saved))
  expect(saved).toEqual(JSON.parse(JSON.stringify(file)))
})

test('the file has what was typed, whatever the language is', () => {
  const model = new Model('x', 'de', 'UTC', 'en')
  ;['1,5', '1.5', '17.11.2026', '=SUM(A1;2,5)', 'WAHR', '20%', '5 €'].forEach((words, at) =>
    model.setUserInput(0, at + 1, 1, words),
  )
  const { tabs } = readModel(model, [{ id: 'a' }])
  expect(tabs[0].cells).toEqual({
    A1: 1.5,
    A2: "'1.5",
    A3: '2026-11-17',
    A4: '=SUM(A1,2.5)',
    A5: 'WAHR',
    A6: 0.2,
    A7: expect.anything(),
  })
  expect(tabs[0].looks).toMatchObject({ A3: { format: 'dd.mm.yyyy' }, A6: { format: '#,##0%' } })
})

test('times are numbers in the sheet, and in the file as people write them', () => {
  const file = sheet({
    cells: {
      A1: '14:30',
      A2: '06:00:05',
      A3: '2027-05-07 14:30',
      A4: '14:30',
      A5: 1.5,
      A6: 0.00001,
      A7: "'14:30",
      A8: "'2027-05-07 14:30",
      A9: '2027-02-30',
      B1: '=SUM(A1,A4)*24',
      B2: 0.5,
      B3: '2027-05-09',
    },
    looks: {
      B3: { format: 'hh:mm' },
      A4: { format: 'h:mm AM/PM' },
      A5: { format: '[h]:mm' },
      A6: { format: 'hh:mm:ss' },
      B1: { format: '0.0' },
    },
  })
  const model = openModel(file)
  const shows = ['A1', 'A2', 'A3', 'A4', 'A5', 'A7', 'B1'].map((name) => shown(model, name))
  expect(shows).toEqual(['14:30', '06:00:05', '2027-05-07 14:30', '2:30 PM', '36:00', '14:30', '29.0'])
  expect(again(file).tabs[0].cells).toEqual(file.tabs[0].cells)
  expect(again(file).tabs[0].looks).toEqual(file.tabs[0].looks)
})

test('a formula keeps the format that someone chose for it', () => {
  const file = sheet({ cells: { A1: '2026-11-17', A2: '2026-11-24', A3: '=A2-A1', A4: '5%', A5: '$5' } })
  const model = openModel(file)
  expect(['A1', 'A3', 'A4', 'A5'].map((name) => shown(model, name))).toEqual(['2026-11-17', '7', '5%', '$5'])
})

test('what a rule or filter changes is not part of the cells', () => {
  const file = sheet({
    cells: { A1: 'n', B1: 'v', A2: 'a', B2: 1, A3: 'b', B3: 2, A4: 'a', B4: 3 },
    rows: { 9: { hidden: true } },
    rules: [
      {
        range: 'B2:B4',
        type: 'CellIs',
        operator: 'GreaterThan',
        formula: '1',
        stop_if_true: false,
        look: { bold: true },
      },
    ],
    filter: {
      range: 'A1:B4',
      columns: [{ column: 1, filter: { type: 'Values', values: ['a'], blanks: false } }],
    },
  })
  const saved = again(file)
  expect(saved.tabs[0].looks).toBeUndefined()
  expect(saved.tabs[0].rows).toEqual({ 9: { hidden: true } })
  expect(saved.tabs[0].filter).toMatchObject(file.tabs[0].filter!)
})

test('what the engine refuses does not keep the rest from opening', () => {
  const file = sheet(
    {
      merged: ['A1:B2', 'B2:C3', 'nonsense'],
      cells: { A1: 'x', B2: 'hidden below', D1: '=SUM(', D2: 7, nonsense: 1, 'A1:B2': 2 },
      looks: { D2: { color: 'tomato', bold: true }, Z: { bold: true } },
      links: { D2: '' },
      rules: [{ range: '?', type: 'None' }],
      filter: { range: 'x' },
    },
    { locale: 'xx', timezone: 'Nowhere/Land', names: [{ name: '1', formula: '' }] },
  )
  const model = openModel(file)
  expect(shown(model, 'A1')).toBe('x')
  expect(shown(model, 'D2')).toBe('7')
  expect(model.getCellStyle(0, 2, 4).style.font.b).toBe(true)
  expect(shown(model, 'D1')).not.toBe('')
  expect(() => parseSheet('{}')).toThrow('not a sheet')
  expect(() => parseSheet('{"type":"folio-sheet","version":2,"tabs":[]}')).toThrow('newer version')
  expect(parseSheet('').tabs).toHaveLength(1)
})

test('several tabs, with names, functions and hidden ones', () => {
  const file: SheetFile = {
    ...sheet({ cells: { A1: "='Other tab'!A1*2", A2: '=TWICE(4)' } }),
    functions: [
      {
        name: 'TWICE',
        formula: 'n*2',
        hidden: false,
        description: '',
        parameters: [{ name: 'n', description: '', optional: false }],
      },
    ],
    styles: [
      {
        name: 'Mine',
        look: { fill: '#ff0000' },
        includes: {
          number_format: false,
          font: false,
          fill: true,
          border: false,
          alignment: false,
          protection: false,
        },
      },
    ],
  }
  file.tabs.push({ id: 'b', name: 'Other tab', hidden: true, cells: { A1: 21 } })
  const model = openModel(file)
  expect([shown(model, 'A1'), shown(model, 'A2')]).toEqual(['42', '8'])
  expect(parseSheet(printSheet(readModel(model, file.tabs)))).toEqual(JSON.parse(JSON.stringify(file)))
})

test('cells of other files', () => {
  const budget = openModel(
    sheet({
      name: 'Plan A',
      cells: { A1: 7, B1: 'food', A2: '=A1/3', B2: 'rent', A3: '2026-11-17', B3: '#N/A', C1: true },
    }),
  )
  const model = openModel(
    sheet({
      cells: {
        A1: `=IMPORTRANGE("Budget","'Plan A'!A1")`,
        A2: '=SUM(importrange("Budget","A1:A2"))',
        A3: '=IMPORTRANGE(D1,"Plan A!A3")',
        A4: '=SUMIF(IMPORTRANGE("Budget","Plan A!B1:B2"),"rent",IMPORTRANGE("Budget","Plan A!A1:A2"))*3',
        A5: '=IMPORTRANGE("Gone","A1")',
        D1: 'Budget',
      },
    }),
  )
  expect(Array.from(importedFiles(model)).sort()).toEqual(['Budget', 'Gone'])
  setImported(
    model,
    new Map([
      ['Budget', valuesOf(budget)],
      ['Gone', []],
    ]),
  )
  expect(['A1', 'A2', 'A3', 'A4', 'A5'].map((name) => shown(model, name))).toEqual([
    '7',
    '9.333333333',
    '46343',
    '7',
    '#N/A',
  ])
  // Newer values take the place of these.
  budget.setUserInput(0, 1, 1, '8')
  setImported(model, new Map([['Budget', valuesOf(budget)]]))
  expect(shown(model, 'A1')).toBe('8')
  const { tabs, functions } = readModel(model, [{ id: 'a' }])
  expect(tabs).toHaveLength(1)
  expect(functions).toEqual([])
})

test('a large sheet is read and written fast enough to save while someone types', () => {
  const model = new Model('x', 'en', 'UTC', 'en')
  model.pauseEvaluation()
  for (let row = 1; row <= 2000; row++)
    for (let column = 1; column <= 10; column++) model.setUserInput(0, row, column, String(row * column))
  model.updateRangeStyle(areaOf(0, rangeAt('A1:J2000')!), 'font.b', 'true')
  model.resumeEvaluation()
  const file = readModel(model, [{ id: 'a' }])
  expect(Object.keys(file.tabs[0].cells!)).toHaveLength(20_000)
  expect(file.tabs[0].looks).toEqual({ 'A1:J2000': { bold: true } })
  expect(readModel(openModel(file), [{ id: 'a' }])).toEqual(file)
})
