export type Axis = 'row' | 'column'
export type Change = 'before' | 'after' | 'previous' | 'next' | 'delete'

export interface TableModel {
  rows: string[][]
  rules: string[]
  indent: string
}

// Only an even run of backslashes makes the following pipe a delimiter.
// Keep the original inline Markdown, including escapes, out of the rendered DOM.
function splitRow(line: string) {
  line = line.trim()
  const cells: string[] = []
  let start = line.startsWith('|') ? 1 : 0
  for (let i = start; i < line.length; i++) {
    if (line[i] === '\\') i++
    else if (line[i] === '|') {
      cells.push(line.slice(start, i).trim())
      start = i + 1
    }
  }
  if (start < line.length || !cells.length) cells.push(line.slice(start).trim())
  return cells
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
