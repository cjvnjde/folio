import { describe, expect, it } from 'vitest'
import { propertyPatches, properties, type Field } from '../../markdown/properties'
import { blankRow, fits, mergeRows, rowsFor } from './propertyRows'

const read = (header: string) => properties(`---\n${header}\n---\n`).fields
const shown = (rows: Field[]) => rows.map(({ name, value }) => `${name}: ${value}`)

describe('properties that change in the file while the table is open', () => {
  const before = read('status: open\ndue: 2027-01-02')
  const [status, due] = rowsFor(before)

  it('are taken over', () => {
    const after = read('status: done\nowner: me')
    expect(mergeRows(before, after, [status, due])).toEqual(rowsFor(after))
  })

  it('leave a value alone that has been typed but not saved', () => {
    const typed = { ...status, value: 'waiting' }
    const after = read('due: 2027-05-05\nstatus: done')
    expect(shown(mergeRows(before, after, [typed, due]))).toEqual(['due: 2027-05-05', 'status: waiting'])
  })

  it('leave new rows alone, with and without a name', () => {
    const rows = [status, due, { ...blankRow(), name: 'owner', value: 'me' }, blankRow()]
    const after = read('status: done')
    expect(shown(mergeRows(before, after, rows))).toEqual(['status: done', 'owner: me', ': '])
  })

  it('leave a typed value alone when the property was deleted', () => {
    const rows = [{ ...status, value: 'waiting' }, due]
    expect(shown(mergeRows(before, read('due: 2027-01-02'), rows))).toEqual([
      'due: 2027-01-02',
      'status: waiting',
    ])
  })

  it('replace the rows that were just saved', () => {
    const text = '---\nstatus: open\ntags: [a]\n---\n'
    const start = properties(text).fields
    const [state, tags] = rowsFor(start)
    const rows: Field[] = [
      { ...state, name: ' state ' },
      { ...tags, value: 'a,b' },
      { name: 'day', type: 'Text', value: '2027-01-02' },
      { name: 'size', type: 'Number', value: '1.50' },
    ]
    const saved = propertyPatches(text, rows)
      .toSorted((a, b) => b.from - a.from)
      .reduce((all, { from, to, replacement }) => all.slice(0, from) + replacement + all.slice(to), text)
    const { fields } = properties(saved)
    expect(mergeRows(start, fields, rows)).toEqual(rowsFor(fields))
  })
})

it('knows which values a type can have', () => {
  const field = (type: Field['type'], value: string) => fits({ name: 'x', type, value })
  expect(field('Date', '')).toBe(false)
  expect(field('Date', 'soon')).toBe(false)
  expect(field('Date', '2027-01-02')).toBe(true)
  expect(field('Number', '')).toBe(false)
  expect(field('Number', 'many')).toBe(false)
  expect(field('Number', '1.5')).toBe(true)
  expect(field('List', '')).toBe(true)
  expect(field('Checkbox', 'maybe')).toBe(true)
})
