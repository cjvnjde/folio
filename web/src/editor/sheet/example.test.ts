import './testEngine'
import { expect, test } from 'vitest'
import example from './example.sheet?raw'
import cells from './example.cells.json'
import { openModel } from './openModel'
import { cellReader } from './rangeCells'
import { readModel } from './readModel'
import { parseSheet, printSheet } from './sheetFile'

// internal/sheet reads the same two files. Both have to write the same bytes, and to get the
// same results.
test('a file and its results are the same as on the server', () => {
  const file = parseSheet(example)
  expect(printSheet(file)).toBe(example)
  const model = openModel(file)
  const read = cellReader(model)
  const results = Object.fromEntries(
    Object.entries(cells).map(([name]) => {
      const { values, texts } = read(name)!
      return [name, [values[0][0], texts[0][0]]]
    }),
  )
  expect(results).toEqual(cells)
  expect(printSheet(readModel(model, file.tabs))).toBe(example)
  model.free()
})
