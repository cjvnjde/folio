import { cellValue, parseTable } from '../tables/tableModel'
import { asMarkdown, longestHtml } from './clipboard'

// Rows of text with a tab between the cells. One with a line break or a tab in it has quotes around it.
function split(text: string) {
  const rows: string[][] = []
  const lines = '\n' + text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  for (const [, before, quoted, plain] of lines.matchAll(
    /([\n\t])(?:"((?:[^"]|"")*)"(?![^\n\t])|([^\n\t]*))/g,
  )) {
    if (before === '\n') rows.push([])
    rows.at(-1)!.push(quoted?.replaceAll('""', '"') ?? plain)
  }
  return rows
}

// The cells of a table that has nothing around it.
function tableIn(markdown: string) {
  const source = markdown.trim()
  if (!source.split('\n').every((line) => line.startsWith('|'))) return
  const table = parseTable(source)
  return table?.rows.map((row) => table.rules.map((_, column) => cellValue(row, column)))
}

/**
 * The cells that were copied from a spreadsheet or another table, as Markdown or as `plain` text.
 * Nothing if it is text, or only one cell.
 */
export function pastedCells(data: DataTransfer, plain = false) {
  const html = data.getData('text/html')
  const cells = split(data.getData('text/plain'))
  const isEven = cells.every(({ length }) => length === cells[0].length)
  // Code has tabs too, but at the start of its lines.
  if (!html) return isEven && cells[0].length > 1 && cells.some(([first]) => first) ? cells : undefined
  if (html.length > longestHtml || !/<table\b/i.test(html)) return
  const table = tableIn(asMarkdown(html))
  return table && plain && isEven ? cells : table
}
