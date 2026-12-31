import { ChangeSet, Text } from '@codemirror/state'
import { marked, type Tokens } from 'marked'
import { describe, expect, it } from 'vitest'
import {
  cellChange,
  cellValue,
  changeSource,
  changeTable,
  fillCells,
  parseTable,
  serializeTable,
  setCell,
  tableChanges,
  type TableModel,
} from './tableModel'

function rendered(model: TableModel) {
  return marked.lexer(serializeTable(model))[0] as Tokens.Table
}

describe('copied cells in a table', () => {
  const source = 'A | B\n:-- | ---\n1 |  2\n3 | 4'
  it('fill the cells from one on, and leave the rest as it was written', () => {
    expect(fillCells(source, 2, 0, [['x', 'y|z']])).toBe('A | B\n:-- | ---\n1 |  2\nx | y\\|z')
    expect(fillCells(source, 0, 1, [['C'], ['two\nlines']])).toBe(
      'A | C\n:-- | ---\n1 |  two<br>lines\n3 | 4',
    )
  })
  it('add the rows and columns that are missing', () => {
    const after = parseTable(fillCells(source, 2, 1, [['a', 'b'], ['c', 'd'], ['e']]))!
    expect(after.rows).toEqual([
      ['A', 'B', ''],
      ['1', '2', ''],
      ['3', 'a', 'b'],
      ['', 'c', 'd'],
      ['', 'e', ''],
    ])
    expect(after.rules).toEqual([':--', '---', '---'])
  })
  it('keep the place of a table in a list', () => {
    const inList = '| A |\n  | --- |\n  | 1 |'
    expect(fillCells(inList, 1, 0, [['x'], ['y']])).toBe('| A |\n  | --- |\n  | x |\n  | y |')
  })
})

describe('the difference between two versions of a table', () => {
  const source = '| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |'
  it.each(['row', 'column'] as const)('writes every change of a %s and never moves the table', (axis) => {
    for (const index of [0, 1])
      for (const change of ['before', 'after', 'previous', 'next', 'delete'] as const) {
        const table = parseTable(source)!
        changeTable(table, axis, index, change)
        const after = serializeTable(table)
        const changes = ChangeSet.of(tableChanges(source, after), source.length)
        expect(changes.apply(Text.of(source.split('\n'))).toString()).toBe(after)
        expect(changes.mapPos(0, 1)).toBe(0)
      }
  })

  it('is only the new row', () => {
    const table = parseTable(source)!
    changeTable(table, 'row', 2, 'after')
    expect(tableChanges(source, serializeTable(table))).toEqual([
      { from: source.length, to: source.length, insert: '\n|  |  |' },
    ])
  })
})

describe('the source after a row or column has changed', () => {
  const source = '| fruit  | price |\n|--------|------:|\n| apple  |     1 |\n| a\\|b   |    20 |'

  it('keeps the spaces and rules of all other cells', () => {
    expect(changeSource(source, 'row', 1, 'after')).toBe(
      '| fruit  | price |\n|--------|------:|\n| apple  |     1 |\n|  |  |\n| a\\|b   |    20 |',
    )
    expect(changeSource(source, 'row', 1, 'delete')).toBe(
      '| fruit  | price |\n|--------|------:|\n| a\\|b   |    20 |',
    )
    expect(changeSource(source, 'column', 0, 'after')).toBe(
      '| fruit  |  | price |\n|--------|---|------:|\n| apple  |  |     1 |\n| a\\|b   |  |    20 |',
    )
    expect(changeSource(source, 'column', 1, 'previous')).toBe(
      '| price | fruit  |\n|------:|--------|\n|     1 | apple  |\n|    20 | a\\|b   |',
    )
  })

  it.each([
    source,
    '| A | B |\n| :-- | --- |\n| x | y | hidden |\n| z |',
    'A | B\n--- | ---\nfoo | bar\nx',
    '| A |\n| - |\nfoo\n| b |',
    'A\n| - |\nfoo\nb',
    '| A | B |\n  | --- | --- |\n  | 1  | 2 |  \n  |3|4|',
  ])('says the same as the table on the screen: %j', (source) => {
    for (const axis of ['row', 'column'] as const)
      for (const index of [0, 1])
        for (const change of ['before', 'after', 'previous', 'next', 'delete'] as const) {
          const table = parseTable(source)!
          if (axis === 'column' && index >= table.rules.length) continue
          changeTable(table, axis, index, change)
          const after = changeSource(source, axis, index, change)
          expect(parseTable(after)).toEqual(table)
          // The table ends at an empty line.
          expect(after).not.toMatch(/^\s*$/m)
        }
  })
})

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

  it.each(['', '- item', '1. item', '# title', '> quote', '```', '<div>', '+ item', '***'])(
    'keeps a row without outer pipes in the table when its first cell becomes %j',
    (value) => {
      for (const row of ['foo', 'foo | bar']) {
        const source = `| A | B |\n| --- | --- |\n${row}\n| 1 | 2 |`
        const table = parseTable(source)!
        setCell(table.rows[1], 0, value)
        const { from, to, insert } = cellChange(source, 1, 0, table.rows[1])
        const [first, ...others] = marked.lexer(source.slice(0, from) + insert + source.slice(to))
        expect(others).toEqual([])
        expect((first as Tokens.Table).rows.map((cells) => cells[0].text)).toEqual([value, '1'])
      }
    },
  )

  it('leaves a row without outer pipes as it is for plain text', () => {
    const table = parseTable('A | B\n--- | ---\nfoo | bar')!
    setCell(table.rows[1], 0, '2 cats')
    expect(cellChange('A | B\n--- | ---\nfoo | bar', 1, 0, table.rows[1])).toEqual({
      from: 16,
      to: 19,
      insert: '2 cats',
    })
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
