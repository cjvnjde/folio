import { plainText } from '../../markdown/plain'
import type { ChartSettings, Combination } from './chartSettings'

// Reads the cells of a table as the numbers of a chart.

/** The table of a chart: its cells, or that it has too many of them, or nothing if there is none. */
export type ChartTable = TableCells | 'large' | null
export const TOO_LARGE = 'This table is too large for a chart.'

export interface TableCells {
  headers: string[]
  rows: string[][]
}

/** The numbers of one column. A cell without one is null. */
export interface Numbers {
  values: (number | null)[]
  /** What all numbers have in front or behind, such as “€” or “ km”. */
  before: string
  after: string
  /** The most digits that any of them has after the decimal point. */
  digits: number
}

export interface Column {
  name: string
  /** What the cells say, without Markdown. */
  texts: string[]
  /** Missing if most cells are something else. */
  numbers?: Numbers
}

/** One group of bars, one line, or the slices of a donut. */
export interface Series {
  name: string
  values: (number | null)[]
  format: (value: number) => string
  before: string
  after: string
}

export interface ChartData {
  labels: string[]
  /** What the labels are, such as Month. */
  by: string
  series: Series[]
  /** How many labels the table has, also those that don't fit. */
  count: number
}

export const MOST_LABELS = 500
/** More slices can't be told apart by their colors. */
export const MOST_SLICES = 8

const markdown = /[\\`*_~[\]<>&!#$=^:]/
const words = (cell: string) => (markdown.test(cell) ? plainText(cell) : cell).replace(/\s+/g, ' ').trim()

// One number with at most one word or sign on each side: “€40”, “12 km”, “-3.5 %”, “CHF 20”
// or “1.5M”. A date, a time or an address is none.
const written =
  /^(?<sign>[-−+]?)\s*(?<before>(?:\p{Sc}|[A-Z]{3}(?=\s?[-−\d]))\s?)?(?<inner>[-−]?)(?<number>\d[\d.,]*|[.,]\d+)(?<size>k|K|M|bn)?(?<after>\s?[^\d\s.,:;-][^\d\s]{0,11})?$/u
const spaces = /(?<=\d)[ \u00a0\u202f'’_](?=\d{3}(?!\d))/g
const sizes: Record<string, number> = { k: 1e3, K: 1e3, M: 1e6, bn: 1e9 }

type Point = '.' | ','

/** What a column has for its decimal point. “1,200” alone could be either, and counts as 1200. */
function pointOf(numbers: string[]): Point {
  const other = (mark?: string): Point => (mark === ',' ? '.' : ',')
  for (const number of numbers) {
    const last = /[.,](?=[^.,]*$)/.exec(number)?.[0] as Point | undefined
    if (last && number.includes(other(last))) return last
  }
  for (const number of numbers) {
    const marks = number.match(/[.,]/g) ?? []
    if (marks.length > 1) return other(marks[0])
    if (marks.length && !/^[1-9]\d{0,2}[.,]\d{3}$/.test(number)) return marks[0] as Point
  }
  return '.'
}

function valueOf(number: string, point: Point) {
  const [whole, ...rest] = number.split(point)
  const between = point === '.' ? ',' : '.'
  if (rest.length > 1 || rest[0]?.includes(between)) return NaN
  if (!whole.includes(between)) return Number(`${whole || 0}.${rest[0] || 0}`)
  if (/^\d{1,3}(?:[.,]\d{3})+$/.test(whole)) return Number(`${whole.replace(/[.,]/g, '')}.${rest[0] || 0}`)
  // Another way to write it than in the rest of the column.
  return rest.length ? NaN : Number(number.replace(between, '.'))
}

/**
 * How many digits after the point are enough for numbers up to this one: six, not counting the
 * zeros that all of them start with.
 */
export const mostDigits = (largest: number) =>
  Math.min(20, 6 + (largest > 0 && largest < 0.1 ? Math.ceil(-Math.log10(largest)) - 1 : 0))

/** Reads the texts of a column as numbers, or gives nothing if most are something else. */
export function readNumbers(texts: string[]): Numbers | undefined {
  const parts = texts.map((text) => written.exec(text.replace(spaces, ''))?.groups)
  const found = parts.filter((part) => part !== undefined)
  const filled = texts.filter(Boolean).length
  if (!found.length || found.length * 2 < filled) return
  // All of “12km” and “7km” have the same unit, so its first letter is no size, as in “50kr”.
  const units = new Set(found.map(({ size = '', after = '' }) => size + after))
  if (units.size === 1 && /^\S/.test(found[0].after ?? ''))
    for (const part of found) {
      part.after = [...units][0]
      part.size = ''
    }
  const point = pointOf(found.map(({ number }) => number))
  let digits = 0
  let largest = 0
  const values = parts.map((part) => {
    if (!part) return null
    const value = valueOf(part.number, point) * (part.size ? sizes[part.size] : 1)
    if (!Number.isFinite(value)) return null
    // Very small numbers have an exponent, such as 1.5e-7.
    const [, after = '', exponent = 0] = /(?:\.(\d+))?(?:e-(\d+))?$/.exec(String(value))!
    digits = Math.max(digits, after.length + Number(exponent))
    largest = Math.max(largest, value)
    return /[-−]/.test(part.sign + part.inner) ? -value : value
  })
  const common = (side: 'before' | 'after') => {
    const all = new Set(found.map((part) => part[side] ?? ''))
    return all.size === 1 ? [...all][0] : ''
  }
  digits = Math.min(digits, mostDigits(largest))
  return { values, before: common('before'), after: common('after'), digits }
}

const lastTable = new WeakMap<TableCells, Column[]>()

/** The columns of a table. Those without a name are called by their number. */
export function columnsOf(table: TableCells): Column[] {
  let columns = lastTable.get(table)
  if (!columns) {
    columns = table.headers.map((header, i) => {
      const texts = table.rows.map((row) => words(row[i] ?? ''))
      return { name: words(header) || `Column ${i + 1}`, texts, numbers: readNumbers(texts) }
    })
    lastTable.set(table, columns)
  }
  return columns
}

/** Which columns a chart shows, also where its settings leave that open. */
export interface Choice {
  labels: Column
  values: Column[]
  combine: Combination
  /** Whether some rows have the same label. */
  repeats: boolean
}

export function choose({ labels, values, combine, type }: ChartSettings, columns: Column[]): Choice {
  const named = (name: string) => {
    const column = columns.find((one) => one.name === name)
    if (!column) throw new Error(`The table has no column “${name}”.`)
    return column
  }
  const by = labels ? named(labels) : columns[0]
  const filled = by.texts.filter(Boolean)
  const repeats = new Set(filled).size < filled.length
  if (combine === 'count') return { labels: by, values: [], combine, repeats }
  const first = columns.find((one) => one !== by && one.numbers)
  const chosen = values.length ? values.map(named) : first ? [first] : []
  // Without numbers there is still something to count.
  if (!chosen.length) return { labels: by, values: [], combine: 'count', repeats }
  const empty = chosen.find((one) => !one.numbers)
  if (empty) throw new Error(`The column “${empty.name}” has no numbers.`)
  return { labels: by, values: type === 'donut' ? chosen.slice(0, 1) : chosen, combine, repeats }
}

const formatter = (before: string, after: string, digits: number) => {
  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: digits })
  return (value: number) => (value < 0 ? '-' : '') + before + number.format(Math.abs(value)) + after
}

/** The numbers that a chart shows. Rows with the same label become one. */
export function chartData(settings: ChartSettings, table: TableCells): ChartData {
  const { labels: by, values: columns, combine } = choose(settings, columnsOf(table))
  const rows = new Map<string, number[]>()
  by.texts.forEach((text, row) => {
    const isEmpty = columns.every(({ numbers }) => numbers!.values[row] === null)
    if (!text && isEmpty) return
    const label = text || '–'
    const same = rows.get(label)
    if (same) same.push(row)
    else rows.set(label, [row])
  })
  if (!rows.size) throw new Error('The table has nothing to show yet.')
  const groups = [...rows].slice(0, MOST_LABELS)
  const series = columns.map(({ name, numbers }): Series => {
    const { values, before, after, digits } = numbers!
    const precise = combine === 'average' ? Math.max(digits, 2) : digits
    return {
      name,
      before,
      after,
      format: formatter(before, after, precise),
      values: groups.map(([, group]) => {
        const all = group.map((row) => values[row]).filter((value) => value !== null)
        if (!all.length) return null
        const sum = all.reduce((total, value) => total + value, 0)
        return Number((combine === 'average' ? sum / all.length : sum).toFixed(precise))
      }),
    }
  })
  if (!series.length)
    series.push({
      name: 'Count',
      before: '',
      after: '',
      format: formatter('', '', 0),
      values: groups.map(([, group]) => group.length),
    })
  return { labels: groups.map(([label]) => label), by: by.name, series, count: rows.size }
}

export interface Slice {
  name: string
  value: number
  /** Whether it is all the small ones together. */
  isRest?: boolean
}

/** The slices of a donut, in the order of the table. Small ones become one if there are many. */
export function slicesOf({ labels, series: [{ values }] }: ChartData): Slice[] {
  if (values.some((value) => value !== null && value < 0))
    throw new Error('A donut can’t show negative numbers. Choose another type.')
  const all = labels.map((name, i) => ({ name, value: values[i] ?? 0 })).filter(({ value }) => value > 0)
  if (!all.length) throw new Error('The table has nothing to show yet.')
  if (all.length <= MOST_SLICES) return all
  const large = new Set([...all].sort((a, b) => b.value - a.value).slice(0, MOST_SLICES - 1))
  const others = all.filter((slice) => !large.has(slice)).reduce((sum, { value }) => sum + value, 0)
  return [...all.filter((slice) => large.has(slice)), { name: 'Other', value: others, isRest: true }]
}
