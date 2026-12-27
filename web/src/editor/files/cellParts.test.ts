import { expect, it } from 'vitest'
import { cellAt, placeOfCell } from './cellParts'

const names = ['Lake', 'Height, in meters', '', '2']

it('names a cell as a person sees it, and finds it again', () => {
  for (const [cell, place] of [
    [{ row: 2, column: 2 }, 'row 2, column Height, in meters'],
    [{ row: 0, column: 1 }, 'the names of the columns, column Lake'],
    [{ row: 5, column: 3 }, 'row 5, column 3'],
    [{ row: 1, column: 4 }, 'row 1, column 2'],
  ] as const) {
    expect(placeOfCell(cell, names)).toBe(place)
    expect(cellAt(place, names)).toEqual(cell)
  }
})

it('finds nothing for a column that is gone, or another kind of place', () => {
  for (const place of ['row 2, column Depth', 'row 2, column 9', 'line 5', undefined])
    expect(cellAt(place, names)).toBeUndefined()
})
