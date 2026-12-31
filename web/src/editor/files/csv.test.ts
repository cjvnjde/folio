import { describe, expect, it } from 'vitest'
import {
  addColumn,
  addRow,
  applyChanges,
  fillCells,
  inverse,
  keepSeparator,
  moveChanges,
  moveColumnRight,
  moveRowDown,
  readTable,
  removeColumn,
  removeRow,
  setCell,
  type Change,
  type Table,
} from './csv'

const cells = (text: string, tabs?: boolean) => readTable(text, tabs).rows.map((row) => row.cells)
function after(text: string, change: (table: Table) => Change[]) {
  const table = readTable(text)
  const changes = keepSeparator(table, change(table))
  const result = applyChanges(text, changes)
  expect(applyChanges(result, inverse(text, changes))).toBe(text)
  return result
}

describe('reading a table', () => {
  it('finds the separator, also in a file with two lines', () => {
    expect(cells('a;b\r\n1;"x;\r\ny"\r\n')).toEqual([
      ['a', 'b'],
      ['1', 'x;\r\ny'],
    ])
    expect(cells('a,b\n1,"2;3"')).toEqual([
      ['a', 'b'],
      ['1', '2;3'],
    ])
    expect(cells('a, b\t2\n', true)).toEqual([['a, b', '2']])
  })

  it('reads one column, an empty file, empty lines and rows of different length', () => {
    expect(cells('name\nAda\n\nBob\n')).toEqual([['name'], ['Ada'], [''], ['Bob']])
    expect(cells('')).toEqual([['']])
    expect(readTable('a\n1,2,3\n4').width).toBe(3)
  })

  it('reads line ends of both kinds in one file', () => {
    expect(cells('a,b\r\n1,2\n3,"4"\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
      ['3', '4'],
    ])
    expect(cells('a,b\r1,2\r')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ])
  })

  it('knows where each row is', () => {
    const text = 'a,b\r\n1,"2\r\n3"\r\n4,5'
    const rows = readTable(text).rows.map(({ from, to, end }) => [text.slice(from, to), text.slice(to, end)])
    expect(rows).toEqual([
      ['a,b', '\r\n'],
      ['1,"2\r\n3"', '\r\n'],
      ['4,5', ''],
    ])
  })
})

describe('changing a cell', () => {
  const set = (text: string, row: number, column: number, value: string) =>
    after(text, (table) => setCell(table, row, column, value))

  it('leaves everything else as it was written', () => {
    const text = '"Name";Price ;"Note"\r\n"Ada"; 1,50;"a ""b"""\r\n'
    expect(set(text, 1, 1, '2')).toBe('"Name";Price ;"Note"\r\n"Ada";2;"a ""b"""\r\n')
    expect(set(text, 1, 0, 'Bob')).toBe('"Name";Price ;"Note"\r\n"Bob"; 1,50;"a ""b"""\r\n')
    expect(set(text, 1, 2, 'c')).toBe('"Name";Price ;"Note"\r\n"Ada"; 1,50;"c"\r\n')
    expect(set(text, 1, 2, 'a "b"')).toBe(text)
  })

  it('puts quotes around a value that needs them', () => {
    expect(set('a,b\n1,2\n', 1, 0, 'x, y')).toBe('a,b\n"x, y",2\n')
    expect(set('a,b\n1,2\n', 1, 1, 'say "hi"\nthere')).toBe('a,b\n1,"say ""hi""\nthere"\n')
  })

  it('puts quotes around a value that would read as two columns', () => {
    // The separator is found anew at every read, and a small file has little to go by.
    const one = set('-\r\n', 0, 0, 'a;b')
    expect(one).toBe('"a;b"\r\n')
    expect(cells(one)).toEqual([['a;b']])
    expect(cells(set('a\n1', 1, 0, 'x|y'))).toEqual([['a'], ['x|y']])
    // Where the separator is clear, the value stays as it was typed.
    expect(set('"Name";Price\r\n"Ada"; 1,50\r\n', 1, 1, '2,75')).toBe('"Name";Price\r\n"Ada";2,75\r\n')
  })

  it('keeps the line ends in a cell, and does not count them as a change', () => {
    const text = 'a\r\n"x\r\ny"\r\n'
    expect(set(text, 1, 0, 'x\ny')).toBe(text)
    expect(set(text, 1, 0, 'x\nz')).toBe('a\r\n"x\r\nz"\r\n')
  })

  it('fills a row that is too short', () => {
    expect(set('a,b,c\n1\n\n', 1, 2, '3')).toBe('a,b,c\n1,,3\n\n')
    expect(set('a,b,c\n1\n\n', 2, 1, '2')).toBe('a,b,c\n1\n,2\n')
    expect(set('', 0, 0, 'Name')).toBe('Name')
  })

  it('writes only the row again when its quotes are not clear', () => {
    expect(set('a,b\n"x"y,2\n3,4\n', 0, 0, 'c')).toBe('c,b\n"x"y,2\n3,4\n')
    const odd = 'a,b\n"x" "y",2\n'
    expect(cells(set(odd, 1, 0, 'z'))[1][0]).toBe('z')
  })
})

describe('copied cells', () => {
  const fill = (text: string, row: number, column: number, copied: string[][]) =>
    after(text, (table) => fillCells(table, row, column, copied))

  it('fill the cells from one on, and leave the rest as it was written', () => {
    expect(fill('a,"b"\r\n1, 2\r\n3,4\r\n', 1, 1, [['x'], ['y,z']])).toBe('a,"b"\r\n1,x\r\n3,"y,z"\r\n')
    expect(fill('a,b,c\n1\n\n', 1, 1, [['x', 'y'], ['z']])).toBe('a,b,c\n1,x,y\n,z\n')
    expect(cells(fill('a,b\n"x" "y",2\n', 1, 1, [['z']]))[1][1]).toBe('z')
  })

  it('add the rows and columns that are missing', () => {
    expect(
      fill('a,b\n1,2\n', 1, 1, [
        ['x', 'y'],
        ['z', ''],
      ]),
    ).toBe('a,b,\n1,x,y\n,z,\n')
    expect(fill('a,b\r\n1,2', 2 - 1, 0, [['x'], ['y'], ['z']])).toBe('a,b\r\nx,2\r\ny,\r\nz,')
    expect(
      cells(
        fill('', 0, 0, [
          ['Name', 'Price'],
          ['Tea', '1,50'],
        ]),
      ),
    ).toEqual([
      ['Name', 'Price'],
      ['Tea', '1,50'],
    ])
  })
})

describe('changing rows and columns', () => {
  it('adds a row, also after a last line without a line break', () => {
    expect(after('a,b\r\n1,2\r\n', (table) => addRow(table, 1))).toBe('a,b\r\n,\r\n1,2\r\n')
    expect(after('a,b\n1,2\n', (table) => addRow(table, 2))).toBe('a,b\n1,2\n,\n')
    expect(after('a,b\n1,2', (table) => addRow(table, 2))).toBe('a,b\n1,2\n,')
    expect(cells(after('a\n1\n', (table) => addRow(table, 2)))).toEqual([['a'], ['1'], ['']])
  })

  it('removes and moves rows', () => {
    expect(after('a\n1\n2\n', (table) => removeRow(table, 1))).toBe('a\n2\n')
    expect(after('a\n1\n2', (table) => moveRowDown(table, 1))).toBe('a\n2\n1')
  })

  it('adds, removes and moves columns, and skips empty lines', () => {
    const text = 'a,"b"\n1,"2,3"\n\n4\n'
    expect(after(text, (table) => addColumn(table, 1))).toBe('a,,"b"\n1,,"2,3"\n\n4,\n')
    expect(after(text, (table) => addColumn(table, 2))).toBe('a,"b",\n1,"2,3",\n\n4\n')
    expect(after(text, (table) => addColumn(table, 0))).toBe(',a,"b"\n,1,"2,3"\n\n,4\n')
    expect(after(text, (table) => removeColumn(table, 1))).toBe('a\n1\n\n4\n')
    expect(after(text, (table) => removeColumn(table, 0))).toBe('"b"\n"2,3"\n\n""\n')
    expect(after(text, (table) => moveColumnRight(table, 0))).toBe('"b",a\n"2,3",1\n\n,4\n')
  })

  it('keeps a row that a removed column leaves without text', () => {
    const left = after('a,b\n,x', (table) => removeColumn(table, 1))
    expect(left).toBe('a\n""')
    expect(cells(left)).toEqual([['a'], ['']])
    expect(cells(after('a,b\nx,\n1,2\n', (table) => removeColumn(table, 0)))).toEqual([['b'], [''], ['2']])
  })
})

describe('a file whose separator is not clear any more', () => {
  it.each([
    ['Name;Price\r\nApple;1,50\r\nPear;2,20\r\n', 'Price\r\n"1,50"\r\n"2,20"\r\n'],
    ['Date;Note\n2026-01-01;Milk, bread\n2026-01-02;Eggs, tea\n', 'Note\n"Milk, bread"\n"Eggs, tea"\n'],
    // Without a comma or semicolon in it, the text stays as it was written.
    ['Name;Price\nApple;1\n', 'Price\n1\n'],
  ])('keeps its cells when a column is removed: %j', (text, left) => {
    expect(after(text, (table) => removeColumn(table, 0))).toBe(left)
  })

  it('keeps its cells when its clear row is removed', () => {
    const text = 'City;Price\nBerlin, Mitte;1,50\nParis, Est;1,70'
    const left = after(text, (table) => removeRow(table, 0))
    expect(cells(left)).toEqual([
      ['Berlin, Mitte', '1,50'],
      ['Paris, Est', '1,70'],
    ])
  })
})

describe('changes in a newer version', () => {
  const before = 'a,b\n1,2\n3,4\n'
  function move(now: string, change = (table: Table) => setCell(table, 2, 1, '5'), text = before) {
    const table = readTable(text)
    const changes = moveChanges(change(table), table, now)
    return changes && applyChanges(now, changes)
  }

  it('finds their place again', () => {
    expect(move('a,b\n1,2\n3,4\n')).toBe('a,b\n1,2\n3,5\n')
    expect(move('a,b\nnew,0\n1,20\n3,4\n6,7\n')).toBe('a,b\nnew,0\n1,20\n3,5\n6,7\n')
  })

  it('do not overwrite another change of the same place', () => {
    expect(move('a,b\n1,2\n3,9\n')).toBeUndefined()
    expect(move('a,b\n1,2\n')).toBeUndefined()
  })

  it('never become one value with what someone else typed in the same cell', () => {
    expect(move('a,b\n1,2\n3,40\n')).toBeUndefined()
    expect(move('a,b\n1,2\n3,14\n')).toBeUndefined()
    expect(move('a,b\n1,2\n3,"4, or 5"\n')).toBeUndefined()
    expect(move('a,b\n,7\n', (table) => setCell(table, 1, 1, '5'), 'a,b\n,\n')).toBeUndefined()
    // A new column would cut the value into two.
    expect(move('a,b\n1,2\n3,14\n', (table) => addColumn(table, 1))).toBeUndefined()
  })

  it('stay in their cell when there are new rows and columns beside it', () => {
    expect(move('a,x,b\n1,,2\n3,,4\n')).toBe('a,x,b\n1,,2\n3,,5\n')
    expect(move('a,b,x\n1,2,\n3,4,\n')).toBe('a,b,x\n1,2,\n3,5,\n')
    expect(move('a,b\n1,2\n3,4\n6,7')).toBe('a,b\n1,2\n3,5\n6,7')
    expect(move('a,b\nnew,0\n1,2\n3,4\n', (table) => addRow(table, 1))).toBe('a,b\nnew,0\n,\n1,2\n3,4\n')
  })
})
