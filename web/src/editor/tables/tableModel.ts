import { changesBetween } from '../text/buffer'

export type Axis = 'row' | 'column'
export type Change = 'before' | 'after' | 'previous' | 'next' | 'delete'

export interface TableModel {
  rows: string[][]
  rules: string[]
  indent: string
}

// What is between the pipes of a row, with the space around it. Only an even run of
// backslashes makes the following pipe a delimiter. Keep the original inline Markdown,
// including escapes, out of the rendered DOM.
function segments(line: string) {
  const found: { from: number; to: number }[] = []
  const end = line.trimEnd().length
  let from = line.length - line.trimStart().length
  if (line[from] === '|') from++
  for (let to = from; to < end; to++) {
    if (line[to] === '\\') to++
    else if (line[to] === '|') {
      found.push({ from, to })
      from = to + 1
    }
  }
  const open = from < end
  if (open || !found.length) found.push({ from, to: end })
  return { found, open }
}

export function cellRanges(line: string) {
  return segments(line).found.map((segment) => {
    const raw = line.slice(segment.from, segment.to)
    const text = raw.trim()
    // An empty cell begins after its first space, and keeps the other one.
    const from = segment.from + (text ? raw.indexOf(text) : Math.min(1, raw.length))
    return { from, to: from + text.length }
  })
}

function splitRow(line: string) {
  return cellRanges(line).map(({ from, to }) => line.slice(from, to))
}

/** The line of a row. Rows count from the header, without the rule row below it. */
export function rowRange(source: string, row: number) {
  let from = 0
  for (let i = 0; i < (row ? row + 1 : 0); i++) from = source.indexOf('\n', from) + 1
  const end = source.indexOf('\n', from)
  return { from, to: end < 0 ? source.length : end }
}

/** Where a cell begins in the source, or the end of a row that is too short to have it. */
export function cellStart(source: string, row: number, col: number) {
  const { from, to } = rowRange(source, row)
  const cell = cellRanges(source.slice(from, to))[col]
  return cell ? from + cell.from : to
}

/** The cell at an offset of the source. */
export function cellAt(source: string, offset: number) {
  const line = source.slice(0, offset).split('\n').length - 1
  if (line === 1) return
  const row = Math.max(0, line - 1)
  const { from, to } = rowRange(source, row)
  const cells = cellRanges(source.slice(from, to))
  const col = cells.findIndex((cell) => offset <= from + cell.to)
  return { row, col: col < 0 ? cells.length - 1 : col }
}

// Text at the start of a line that can't begin a list, a heading or another block.
const plainStart = /^(?!\d+[.)])[\p{L}\p{N}]/u

export interface TableChange {
  from: number
  to: number
  insert: string
}

/**
 * What differs between two versions of a table. The rest stays as it is in the
 * note, with its line endings and comments.
 */
export function tableChanges(before: string, after: string): TableChange[] {
  // Text inserted right where the table begins would count as text above it.
  if (before[0] !== after[0]) return [{ from: 0, to: before.length, insert: after }]
  const changes: TableChange[] = []
  changesBetween(before.slice(1), after.slice(1)).iterChanges((from, to, _fromB, _toB, text) =>
    changes.push({ from: from + 1, to: to + 1, insert: text.toString() }),
  )
  return changes
}

// A cell edit should not reformat other rows or change their line endings.
// A missing or newly empty edge cell can require additional pipe delimiters.
export function cellChange(source: string, row: number, col: number, cells: string[]): TableChange {
  const { from: start, to: end } = rowRange(source, row)
  const line = source.slice(start, end)
  const range = cellRanges(line)[col]
  const insert = cells[col]
  const delimited = col > 0 || line.trimStart().startsWith('|')
  if (range && (delimited || plainStart.test(insert))) {
    const next = splitRow(line.slice(0, range.from) + insert + line.slice(range.to))
    if (next.length === cells.length && next.every((cell, i) => cell === cells[i]))
      return { from: start + range.from, to: start + range.to, insert }
  }
  const indent = line.length - line.trimStart().length
  return { from: start + indent, to: start + line.length, insert: `| ${cells.join(' | ')} |` }
}

export const applied = (source: string, { from, to, insert }: TableChange) =>
  source.slice(0, from) + insert + source.slice(to)

export function parseTable(source: string): TableModel | undefined {
  const lines = source.split('\n')
  if (lines.length < 2) return
  const header = splitRow(lines[0]),
    rules = splitRow(lines[1])
  if (header.length !== rules.length || rules.some((rule) => !/^:?-+:?$/.test(rule))) return
  const rows = [header]
  for (let i = 2; i < lines.length; i++) rows.push(splitRow(lines[i]))
  return { rows, rules, indent: /^[ \t]*/.exec(lines[1])![0] }
}

const rowLine = (cells: string[]) => `| ${cells.join(' | ')} |`

export function serializeTable({ rows, rules, indent }: TableModel) {
  const [header, ...body] = rows
  return [header, rules, ...body].map(rowLine).join('\n' + indent)
}

export function cellValue(row: string[], col: number) {
  return (row[col] ?? '').replaceAll('\\|', '|')
}

/**
 * Text for a cell, which has no lines of its own in Markdown. A line break at the end only ends
 * the last one, as in what a spreadsheet copies.
 */
export const asLine = (text: string) => text.replace(/[\r\n]+$/, '').replace(/\r\n?|\n/g, '<br>')

export function setCell(row: string[], col: number, value: string) {
  value = asLine(value.trim())
  if (value === cellValue(row, col)) return false
  let encoded = '',
    start = 0
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '\\') i++
    else if (value[i] === '|') {
      encoded += value.slice(start, i) + '\\|'
      start = i + 1
    }
  }
  while (row.length < col) row.push('')
  row[col] = encoded + value.slice(start)
  return true
}

/**
 * Puts copied cells into a table, from one of its cells on. The table grows for those that are
 * beyond its end. The rest stays as it was written.
 */
export function fillCells(source: string, row: number, col: number, copied: string[][]) {
  const width = col + Math.max(...copied.map((cells) => cells.length))
  const { rules, indent } = parseTable(source)!
  for (let count = rules.length; count < width; count++)
    source = changeSource(source, 'column', count - 1, 'after')
  const lines = source.split('\n')
  const empty = indent + rowLine(Array<string>(Math.max(rules.length, width)).fill(''))
  for (const [i, values] of copied.entries()) {
    // The rules are below the first row.
    const at = row + i && row + i + 1
    const cells = splitRow((lines[at] ??= empty))
    for (const [j, value] of values.entries())
      if (setCell(cells, col + j, value))
        lines[at] = applied(lines[at], cellChange(lines[at], 0, col + j, cells))
  }
  return lines.join('\n')
}

export function changeTable(
  { rows, rules }: TableModel,
  axis: Axis,
  index: number,
  change: Change,
  widths?: number[],
) {
  const size = axis === 'column' ? rules.length : rows.length
  const target = index + (change === 'previous' ? -1 : change === 'next' || change === 'after' ? 1 : 0)
  const insert = change === 'before' || change === 'after'
  if ((change === 'delete' && size === 1) || target < 0 || (!insert && target >= size)) return index

  function update<T>(items: T[], empty: T) {
    if (insert) items.splice(target, 0, empty)
    else if (change === 'delete') items.splice(index, 1)
    else [items[index], items[target]] = [items[target], items[index]]
  }
  if (axis === 'column') {
    for (const row of rows) {
      // GFM pads short rows and ignores extra cells. Never discard the latter.
      while (row.length < size) row.push('')
      update(row, '')
    }
    update(rules, '---')
    if (widths) update(widths, widths[index])
  } else {
    update(rows, insert ? Array<string>(rules.length).fill('') : rows[index])
    // The first row is always the header, even when promoting a ragged body row.
    while (rows[0].length < rules.length) rows[0].push('')
    while (rules.length < rows[0].length) {
      rules.push('---')
      widths?.push(widths.at(-1)!)
    }
  }
  return Math.min(target, (axis === 'column' ? rules.length : rows.length) - 1)
}

/** The source of a table after `changeTable`. What stays in it is written as it was. */
export function changeSource(source: string, axis: Axis, index: number, change: Change) {
  const lines = source.split('\n')
  const cellsOf = (line: string) => segments(line).found.map(({ from, to }) => line.slice(from, to))
  const written = new Map(lines.map((line) => [cellsOf(line), line]))
  const [header, rules, ...body] = written.keys()
  const spaced = rules[0].startsWith(' ')
  const indent = /^[ \t]*/.exec(lines[1])![0]
  const table = { rows: [header, ...body], rules, indent }
  changeTable(table, axis, index, change)
  const [first, ...others] = table.rows
  return [first, rules, ...others]
    .map((cells, i) => {
      const line = written.get(cells) ?? ''
      const start = i ? indent : ''
      const framed = line.trimStart().startsWith('|') && !segments(line).open
      // A new row has no line yet, which is not the same as an empty one.
      if (written.has(cells) && cells.join('|') === cellsOf(line).join('|')) {
        if (i && cells !== header) return line
        // Without pipes around it, a row of one cell can't be the header.
        if (i || framed || cells === header) return start + line.trimStart()
      }
      if (!framed) return start + rowLine(cells.map((cell) => cell.trim()))
      const filled = cells.map((cell) => (cell === '---' && spaced ? ' --- ' : cell || '  '))
      return `${start}|${filled.join('|')}|`
    })
    .join('\n')
}
