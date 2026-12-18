import { marked, type Tokens } from 'marked'
import { describe, expect, it } from 'vitest'
import {
  cellChange,
  cellValue,
  changeTable,
  parseTable,
  serializeTable,
  setCell,
  tableSpan,
  type TableModel,
} from './tableModel'

function rendered(model: TableModel) {
  return marked.lexer(serializeTable(model))[0] as Tokens.Table
}

describe('visual Markdown tables', () => {
  it('changes only the selected cell, keeping irregular padding, emoji and escaped delimiters', () => {
    const source = 'L | R\n:--|--:\n  | a\\|b |  🌲  |\n  | x | y |'
    const table = parseTable(source)!
    setCell(table.rows[1], 1, 'wet|dry')
    const { from, to, insert } = cellChange(source, 1, 1, table.rows[1])
    expect(source.slice(from, to)).toBe('🌲')
    expect(insert).toBe('wet\\|dry')
    expect(parseTable(source.slice(0, from) + insert + source.slice(to))).toEqual(table)
  })

  it('adds delimiters when clearing a pipe-less edge or editing a missing cell', () => {
    for (const [col, value] of [
      [0, ''],
      [2, 'added'],
    ] as const) {
      const source = 'A | B | C\n---|---|---\nx | y'
      const table = parseTable(source)!
      setCell(table.rows[1], col, value)
      const { from, to, insert } = cellChange(source, 1, col, table.rows[1])
      expect(parseTable(source.slice(0, from) + insert + source.slice(to))).toEqual(table)
    }
  })

  it('moves a column with its alignment, inline markup, links and escaped pipes intact', () => {
    const table = parseTable('Left | Code\n:--- | ---:\n**one** | `a\\|b`\n[link](x) | [[Note\\|Title]]')!
    changeTable(table, 'column', 1, 'previous')
    const result = rendered(table)
    expect(result.align).toEqual(['right', 'left'])
    expect(result.rows.map((row) => row.map((cell) => cell.text))).toEqual([
      ['`a|b`', '**one**'],
      ['[[Note|Title]]', '[link](x)'],
    ])
  })

  it('keeps literal pipes, backslash pairs and pasted line breaks inside one cell', () => {
    const table = parseTable('| L | R |\n| --- | --- |\n| a\\\\| b\\|c |')!
    expect(cellValue(table.rows[1], 1)).toBe('b|c')
    setCell(table.rows[1], 1, 'a|b\n`x|y`')
    expect(rendered(table).rows[0].map((cell) => cell.text)).toEqual(['a\\\\', 'a|b<br>`x|y`'])
  })

  it('allows deleting back to a single-column header and adding a row again', () => {
    const table = parseTable('| A | B |\n| --- | :---: |\n| x | y |')!
    changeTable(table, 'column', 0, 'delete')
    changeTable(table, 'row', 1, 'delete')
    changeTable(table, 'row', 0, 'delete')
    changeTable(table, 'column', 0, 'delete')
    expect(rendered(table).header[0].text).toBe('B')
    changeTable(table, 'row', 0, 'after')
    setCell(table.rows[1], 0, 'new')
    const result = rendered(table)
    expect(result.align).toEqual(['center'])
    expect(result.rows[0][0].text).toBe('new')
  })

  it('preserves ragged body cells even when promoting an overflow row to the header', () => {
    const table = parseTable('| A | B |\n| :-- | --- |\n| x | y | hidden |\n| z |')!
    changeTable(table, 'column', 0, 'next')
    changeTable(table, 'row', 0, 'delete')
    const result = rendered(table)
    expect(result.header.map((cell) => cell.text)).toEqual(['y', 'x', 'hidden'])
    expect(result.rows[0].map((cell) => cell.text)).toEqual(['', 'z', ''])
  })

  it('can insert before the header without losing its content or changing column alignment', () => {
    const table = parseTable('| Left | Right |\n| :--- | ---: |')!
    changeTable(table, 'row', 0, 'before')
    changeTable(table, 'column', 1, 'before')
    const result = rendered(table)
    expect(result.align).toEqual(['left', null, 'right'])
    expect(result.rows[0].map((cell) => cell.text)).toEqual(['Left', '', 'Right'])
  })
})

describe('table comment anchors', () => {
  const source = '| Trail | Notes |\n| --- | --- |\n| North | 🌲 **Blue** path |\n| East | a\\|b |'
  it('maps partial formatted selections and UTF-16 offsets', () => {
    const point = { row: 1, col: 1, text: '🌲 Blue path' }
    const span = tableSpan(source, { ...point, offset: 3 }, { ...point, offset: 7 })!
    expect(source.slice(span.from, span.to)).toBe('Blue')
  })
  it('preserves separators and escapes across cells, in source order', () => {
    const span = tableSpan(
      source,
      { row: 0, col: 1, text: 'Notes', offset: 2 },
      { row: 2, col: 1, text: 'a|b', offset: 2 },
    )!
    expect(source.slice(span.from, span.to)).toBe(
      'tes |\n| --- | --- |\n| North | 🌲 **Blue** path |\n| East | a\\|',
    )
  })
  it('keeps editor Markdown literal and ignores empty spans', () => {
    const point = { row: 1, col: 1, text: '🌲 **Blue** path', offset: 3 }
    const span = tableSpan(source, point, { ...point, offset: 11 })!
    expect(source.slice(span.from, span.to)).toBe('**Blue**')
    expect(tableSpan(source, point, point)).toBeUndefined()
  })
})
