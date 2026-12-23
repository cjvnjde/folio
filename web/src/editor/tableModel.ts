export type Axis = 'row' | 'column'
export type Change = 'before' | 'after' | 'previous' | 'next' | 'delete'

export interface TableModel {
  rows: string[][]
  rules: string[]
  indent: string
}

// Only an even run of backslashes makes the following pipe a delimiter.
// Keep the original inline Markdown, including escapes, out of the rendered DOM.
export function cellRanges(line: string) {
  const cells: { from: number; to: number }[] = []
  const end = line.trimEnd().length
  let start = line.length - line.trimStart().length
  if (line[start] === '|') start++
  function push(stop: number) {
    const raw = line.slice(start, stop)
    const from = start + raw.length - raw.trimStart().length
    cells.push({ from, to: from + raw.trim().length })
  }
  for (let i = start; i < end; i++) {
    if (line[i] === '\\') i++
    else if (line[i] === '|') {
      push(i)
      start = i + 1
    }
  }
  if (start < end || !cells.length) push(end)
  return cells
}

function splitRow(line: string) {
  return cellRanges(line).map(({ from, to }) => line.slice(from, to))
}

// Rows count from the header. The rule row below it isn't one of them.
function rowRange(source: string, row: number) {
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

export interface CellPoint {
  row: number
  col: number
  text: string
  offset: number
}

// Share the same UTF-16 positions for selecting rendered glyphs and
// painting the corresponding source selection after the grid loses focus.
export function* cellOffsets(raw: string, text: string) {
  let cursor = 0
  for (let i = 0; i < text.length; i++) {
    const next = raw.indexOf(text[i], cursor)
    if (next < 0) continue
    yield { visible: i, raw: next }
    cursor = next + 1
  }
}

// Map the two visible endpoints independently. The stored quote is one
// contiguous Markdown span, including intervening pipes and the rule row.
export function tableSpan(source: string, first: CellPoint, last: CellPoint) {
  function endpoint({ row, col, text, offset }: CellPoint, end: boolean) {
    const { from: start, to: stop } = rowRange(source, row)
    const line = source.slice(start, stop)
    const cell = cellRanges(line)[col]
    if (!cell) return start + line.length
    const raw = line.slice(cell.from, cell.to)
    let cursor = 0
    for (const position of cellOffsets(raw, text)) {
      if (position.visible >= offset) {
        if (!end) return start + cell.from + position.raw
        break
      }
      cursor = position.raw + 1
    }
    return start + cell.from + cursor
  }
  const from = endpoint(first, false),
    to = endpoint(last, true)
  if (from < to) return { from, to }
}

// A cell edit should not reformat other rows or change their line endings.
// A missing or newly empty edge cell can require additional pipe delimiters.
export function cellChange(source: string, row: number, col: number, cells: string[]) {
  const { from: start, to: end } = rowRange(source, row)
  const line = source.slice(start, end)
  const range = cellRanges(line)[col]
  const insert = cells[col]
  if (range) {
    const next = splitRow(line.slice(0, range.from) + insert + line.slice(range.to))
    if (next.length === cells.length && next.every((cell, i) => cell === cells[i]))
      return { from: start + range.from, to: start + range.to, insert }
  }
  const indent = line.length - line.trimStart().length
  return { from: start + indent, to: start + line.length, insert: `| ${cells.join(' | ')} |` }
}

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

export function serializeTable({ rows, rules, indent }: TableModel) {
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`
  const lines = [line(rows[0]), line(rules)]
  for (let i = 1; i < rows.length; i++) lines.push(line(rows[i]))
  return lines.join('\n' + indent)
}

export function cellValue(row: string[], col: number) {
  return (row[col] ?? '').replaceAll('\\|', '|')
}

export function setCell(row: string[], col: number, value: string) {
  value = value.trim().replace(/\r\n?|\n/g, '<br>')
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
