import { expect, it } from 'vitest'
import type { DocumentView } from '../../api'
import { cellAt, keysOfParts, nameOf, partAt, placeOf, placeOfCell, samePart } from './documentPlace'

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

it('finds a part in new content by its name', () => {
  const of = (...names: (string | undefined)[]): DocumentView => ({
    format: 'docx',
    parts: names.map((name) => ({ name })),
  })
  expect(samePart(of('Trip', 'Costs'), of('Summary', 'Trip', 'Costs'), 1)).toBe(2)
  // The second of two that have the same name, or none.
  expect(samePart(of('Day', 'Day'), of('Day', 'Rest', 'Day'), 1)).toBe(2)
  expect(samePart(of(undefined, 'Trip'), of('Summary', undefined, 'Trip'), 0)).toBe(1)
  // It got another name.
  expect(samePart(of('Trip', 'Costs'), of('Trip', 'Prices'), 1)).toBe(1)
  expect(samePart(of('Trip', 'Costs'), of('Trip'), 1)).toBeUndefined()
})

it('finds a sheet in new content by its name, or by its rows', () => {
  const costs = sheets.parts[1]
  const of = (...parts: DocumentView['parts']): DocumentView => ({ format: 'xlsx', parts })
  expect(samePart(sheets, of(costs, { name: 'Trips' }), 1)).toBe(0)
  expect(samePart(sheets, of({ name: 'Trips' }, { ...costs, name: 'Prices' }), 1)).toBe(1)
  expect(samePart(sheets, of({ name: 'Trips' }, { name: 'Prices' }), 1)).toBeUndefined()
  expect(samePart(sheets, of({ name: 'Trips' }), 1)).toBeUndefined()
})

it('gives each part a key that it keeps when others come before it', () => {
  const keys = (...names: string[]) => keysOfParts({ format: 'docx', parts: names.map((name) => ({ name })) })
  const [trip, , day] = keys('Trip', 'Day', 'Day')
  expect(keys('Summary', 'Trip', 'Day', 'Rest', 'Day')).toEqual(expect.arrayContaining([trip, day]))
  expect(new Set(keys('Day', 'Day', '1 Day', '')).size).toBe(4)
})
