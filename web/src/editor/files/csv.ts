import { diff } from '@codemirror/merge'
import Papa from 'papaparse'

// A table in a text file, such as CSV. A change replaces only what it is about, so that all
// else in the file stays as another program wrote it: quotes, line ends and spaces.

/** Text that takes the place of a part of the file. */
export interface Change {
  from: number
  to: number
  text: string
}

export interface Row {
  cells: string[]
  /** Where it begins, where it ends and where the line break after it does. */
  from: number
  to: number
  end: number
}

export interface Table {
  text: string
  delimiter: string
  /** The columns are always separated by tabs, whatever the text looks like. */
  tabs: boolean
  /** The first one has the names of the columns. There is always one. */
  rows: Row[]
  /** How many cells the longest row has. */
  width: number
}

// What separates the cells, by what the first lines look like. Without the empty line at
// the end, which would hide it in a short file.
const separator = (text: string) => Papa.parse(text, { preview: 20, skipEmptyLines: true }).meta.delimiter

export const readTable = (text: string, tabs = false) => split(text, tabs ? '\t' : separator(text), tabs)

/** A table of these cells that is in no text, so nothing can change it. */
export const tableOf = (rows: string[][]): Table => ({
  text: '',
  delimiter: ',',
  tabs: false,
  rows: rows.map((cells) => ({ cells, from: 0, to: 0, end: 0 })),
  width: rows.reduce((width, { length }) => Math.max(width, length), 1),
})

function split(text: string, delimiter: string, tabs: boolean): Table {
  const rows: Row[] = []
  let from = 0
  let width = 1
  Papa.parse<string[]>(text, {
    delimiter,
    newline: text.includes('\n') ? '\n' : '\r',
    // Only the slower way tells where each row ends.
    fastMode: false,
    step({ data: cells, meta: { cursor: end } }) {
      if (end === from) return
      const raw = text.slice(from, end)
      const to = end - /(?:\r?\n|\r)?$/.exec(raw)![0].length
      const last = cells.length - 1
      if (raw.endsWith('\r\n') && cells[last].endsWith('\r')) cells[last] = cells[last].slice(0, -1)
      rows.push({ cells, from, to, end })
      width = Math.max(width, cells.length)
      from = end
    },
  })
  if (!rows.length) rows.push({ cells: [''], from: 0, to: 0, end: 0 })
  return { text, delimiter, tabs, rows, width }
}

export function applyChanges(text: string, changes: Change[]) {
  let result = ''
  let at = 0
  for (const change of changes) {
    result += text.slice(at, change.from) + change.text
    at = change.to
  }
  return result + text.slice(at)
}

/** The changes that make one text out of another. */
export const changesBetween = (before: string, after: string): Change[] =>
  diff(before, after, { scanLimit: 500, timeout: 100 }).map(({ fromA, toA, fromB, toB }) => ({
    from: fromA,
    to: toA,
    text: after.slice(fromB, toB),
  }))

/** What takes the changes back, in the text that they give. */
export function inverse(text: string, changes: Change[]) {
  let moved = 0
  return changes.map(({ from, to, text: added }) => {
    const start = from + moved
    moved += added.length - (to - from)
    return { from: start, to: start + added.length, text: text.slice(from, to) }
  })
}

/** The same changes of a table in a newer text, unless something there changed the same place. */
export function moveChanges(changes: Change[], { text: before, delimiter }: Table, now: string) {
  if (before === now) return changes
  const others = diff(before, now, { scanLimit: 500, timeout: 100 })
  const isEdge = (sign: string) => !sign || sign === '\n' || sign === '\r' || sign === delimiter
  const moved: Change[] = []
  for (const { from, to, text } of changes) {
    let by = 0
    for (const { fromA, toA, fromB, toB } of others) {
      if (toA <= from) by += toB - fromB - (toA - fromA)
      else if (fromA < to || (from === to && fromA < from)) return
    }
    // Right beside this place, a new cell or row is fine. But more of the same cell would
    // become one value with what is written here, and nobody typed that.
    if (isEdge(before.charAt(from - 1)) && !isEdge(now.charAt(from + by - 1))) return
    if (isEdge(before.charAt(to)) && !isEdge(now.charAt(to + by))) return
    moved.push({ from: from + by, to: to + by, text })
  }
  return moved
}

/** Where a row or column is in a newer list of them. Nothing if that isn't clear. */
export function follow(before: string[], after: string[], index: number) {
  const same = (list: string[]) => list.flatMap((item, at) => (item === before[index] ? [at] : []))
  const [old, now] = [same(before), same(after)]
  if (now.length && now.length === old.length) return now[old.indexOf(index)]
  // It changed itself, as every row does with a new column.
  if (before.length === after.length) return index
}

const lineBreak = ({ text }: Table) => /\r?\n|\r/.exec(text)?.[0] ?? '\n'
const written = ({ delimiter }: Table, cells: string[], quotes = false) =>
  Papa.unparse([cells], { delimiter, quotes })

// Where the cells of a row are. Nothing if it isn't clear, as with a stray quote.
function cellRanges({ text, delimiter }: Table, row: Row) {
  const raw = text.slice(row.from, row.to)
  const ranges: { from: number; to: number }[] = []
  let from = 0
  for (;;) {
    let at = from
    if (raw[at] === '"')
      for (at++; at < raw.length && (raw[at] !== '"' || raw[at + 1] === '"');) at += raw[at] === '"' ? 2 : 1
    const next = raw.indexOf(delimiter, at)
    const to = next < 0 ? raw.length : next
    const cell = raw.slice(from, to)
    const value = /^"[^]*"\s*$/.test(cell) ? cell.trimEnd().slice(1, -1).replaceAll('""', '"') : cell
    if (value !== row.cells[ranges.length]) return
    ranges.push({ from: row.from + from, to: row.from + to })
    if (next < 0) return ranges.length === row.cells.length ? ranges : undefined
    from = next + delimiter.length
  }
}

const rewritten = (table: Table, { from, to }: Row, cells: string[], quotes = false): Change => ({
  from,
  to,
  text: written(table, cells, quotes),
})

/**
 * The separator is found anew each time the file is read, and a small file has little to go by.
 * If these changes would make it another one, there are more of them: quotes that hide the text
 * which looks like it.
 */
export function keepSeparator(table: Table, changes: Change[]): Change[] {
  const { text, delimiter, tabs } = table
  const after = applyChanges(text, changes)
  if (tabs || separator(after) === delimiter) return changes
  const wanted = split(after, delimiter, tabs)
  const { rows, width } = wanted
  if (width === 1 && readTable(after).width === 1) return changes
  const quotes = rows
    .filter(({ from, to, cells }) => to > from && (cells.length < width || /[,;|\t]/.test(cells.join(''))))
    .map((row) => rewritten(wanted, row, [...row.cells, ...Array(width - row.cells.length).fill('')], true))
  return changesBetween(text, applyChanges(after, quotes))
}

export function setCell(table: Table, index: number, column: number, value: string): Change[] {
  const { text, delimiter, rows } = table
  const row = rows[index]
  const { cells } = row
  const old = cells[column] ?? ''
  // A field on the page has only the plain line break.
  if (value === old.replace(/\r\n?/g, '\n')) return []
  if (old.includes('\r\n')) value = value.replaceAll('\n', '\r\n')
  if (column >= cells.length) {
    const added = delimiter.repeat(column - cells.length + 1) + written(table, [value])
    return [{ from: row.to, to: row.to, text: added }]
  }
  const range = cellRanges(table, row)?.[column]
  if (!range) return [rewritten(table, row, cells.with(column, value))]
  return [{ ...range, text: written(table, [value], text[range.from] === '"') }]
}

/**
 * Puts copied cells into a table, from one of its cells on. The table grows for those that are
 * beyond its end.
 */
export function fillCells(table: Table, index: number, column: number, copied: string[][]): Change[] {
  const { delimiter, tabs, text } = table
  const width = column + Math.max(...copied.map((cells) => cells.length))
  let wide = table
  while (wide.width < width)
    wide = split(applyChanges(wide.text, addColumn(wide, wide.width)), delimiter, tabs)
  const { rows } = wide
  const changes = copied.slice(0, rows.length - index).flatMap((values, i) => {
    const row = rows[index + i]
    const { cells, to } = row
    const filled = Array.from({ length: Math.max(cells.length, column + values.length) }, (_, at) =>
      at < column ? (cells[at] ?? '') : (values[at - column] ?? cells[at]),
    )
    if (!cellRanges(wide, row)) return [rewritten(wide, row, filled)]
    // A row that is too short gets the rest at its end.
    const beyond = filled.slice(cells.length)
    return [
      ...cells.flatMap((_, at) => setCell(wide, index + i, at, filled[at])),
      ...(beyond.length ? [{ from: to, to, text: delimiter + written(wide, beyond) }] : []),
    ]
  })
  const { to, end } = rows.at(-1)!
  const added = copied.slice(rows.length - index).map((values) => {
    const line = written(
      wide,
      Array.from({ length: wide.width }, (_, at) => values[at - column] ?? ''),
    )
    return end > to ? line + lineBreak(wide) : lineBreak(wide) + line
  })
  if (added.length) changes.push({ from: end, to: end, text: added.join('') })
  return wide === table ? changes : changesBetween(text, applyChanges(wide.text, changes))
}

/** Adds an empty row before the one with this index, or at the end. */
export function addRow(table: Table, index: number): Change[] {
  const { delimiter, rows, width } = table
  // Many programs skip a line that has nothing in it.
  const line = width > 1 ? delimiter.repeat(width - 1) : '""'
  if (index < rows.length) {
    const { from } = rows[index]
    return [{ from, to: from, text: line + lineBreak(table) }]
  }
  const { to, end } = rows.at(-1)!
  return [{ from: end, to: end, text: end > to ? line + lineBreak(table) : lineBreak(table) + line }]
}

export function removeRow({ rows }: Table, index: number): Change[] {
  return [{ from: rows[index].from, to: rows[index].end, text: '' }]
}

/** Moves a row one place down. The line breaks stay where they are. */
export function moveRowDown({ text, rows }: Table, index: number): Change[] {
  const [a, b] = [rows[index], rows[index + 1]]
  const swapped = text.slice(b.from, b.to) + text.slice(a.to, a.end) + text.slice(a.from, a.to)
  return [{ from: a.from, to: b.to, text: swapped }]
}

// An empty line has no columns.
const lines = ({ rows, width }: Table) => rows.filter(({ from, to }) => width === 1 || to > from)

/** Adds an empty column before the one with this index, or at the end. */
export function addColumn(table: Table, index: number): Change[] {
  return lines(table).flatMap((row) => {
    if (index > row.cells.length) return []
    const ranges = cellRanges(table, row)
    if (!ranges) return rewritten(table, row, row.cells.toSpliced(index, 0, ''))
    const at = ranges[index]?.from ?? row.to
    return { from: at, to: at, text: table.delimiter }
  })
}

export function removeColumn(table: Table, index: number): Change[] {
  return lines(table).flatMap((row) => {
    if (index >= row.cells.length) return []
    const ranges = cellRanges(table, row)
    if (!ranges) return rewritten(table, row, row.cells.toSpliced(index, 1))
    const { from, to } = ranges[index]
    const rest = index ? { from: ranges[index - 1].to, to } : { from, to: ranges[1]?.from ?? to }
    // Many programs skip a line that has nothing in it.
    return { ...rest, text: rest.from === row.from && rest.to === row.to ? '""' : '' }
  })
}

/** Moves a column one place to the right. */
export function moveColumnRight(table: Table, index: number): Change[] {
  return lines(table).flatMap((row) => {
    const { cells } = row
    if (index >= cells.length) return []
    const ranges = cellRanges(table, row)
    if (!ranges?.[index + 1])
      return rewritten(
        table,
        row,
        cells.with(index, cells[index + 1] ?? '').toSpliced(index + 1, 1, cells[index]),
      )
    const [a, b] = [ranges[index], ranges[index + 1]]
    const { text, delimiter } = table
    return { from: a.from, to: b.to, text: text.slice(b.from, b.to) + delimiter + text.slice(a.from, a.to) }
  })
}
