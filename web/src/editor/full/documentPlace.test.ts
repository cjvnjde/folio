import { expect, it } from 'vitest'
import type { DocumentView } from '../../api'
import { cellAt, nameOf, partAt, placeOf, placeOfCell } from './documentPlace'

const word: DocumentView = { format: 'docx', parts: [{}, { name: 'Autumn trip', level: 2 }] }
const slides: DocumentView = { format: 'pptx', parts: [{ name: 'Edelweiss' }, {}] }
const sheets: DocumentView = {
  format: 'xlsx',
  parts: [
    { name: 'Trips' },
    {
      name: 'Costs, 2026',
      columns: ['B', 'AA'],
      rows: [
        { number: 1, cells: ['Trail', 'Hut'] },
        { number: 14, cells: ['Ridge', '46'] },
      ],
    },
  ],
}

it('calls a part by its name or its number', () => {
  expect(nameOf('pptx', slides.parts[0], 0)).toBe('Edelweiss')
  expect(nameOf('pptx', slides.parts[1], 1)).toBe('Slide 2')
})

it('finds a part again by the place that it gave', () => {
  expect(placeOf(slides, 1)).toEqual({ page: 2, place: 'slide 2' })
  expect(placeOf(word, 1)).toEqual({ place: 'below “Autumn trip”' })
  expect(placeOf(word, 0)).toEqual({})
  for (const [view, at] of [
    [slides, 1],
    [word, 1],
  ] as const)
    expect(partAt(view, placeOf(view, at))).toBe(at)
  expect(partAt(word, { place: 'below “Gone”' })).toBeUndefined()
  expect(partAt(slides, { page: 9 })).toBeUndefined()
})

it('names a cell as its program does, and finds it again', () => {
  const cell = { row: 1, column: 2 }
  const place = placeOfCell(sheets, 1, cell)
  expect(place).toEqual({ page: 2, place: 'sheet Costs, 2026, cell AA14' })
  expect(cellAt(sheets, 1, place.place)).toEqual(cell)
  // A row without anything in it is not there.
  expect(cellAt(sheets, 1, 'sheet Costs, 2026, cell AA13')).toBeUndefined()
  expect(cellAt(sheets, 0, place.place)).toBeUndefined()
})
