// The file of a sheet: what someone typed and how it looks, and never what the formulas give, which
// the engine finds out again. It is text with one cell in each line, so that people, Git and the
// assistant can read and compare it. internal/sheet/file.go reads and writes the same.

/** What is in a cell, as if it was typed into an English sheet. A date is 2026-11-17, and an apostrophe in front makes it text. */
export type Value = string | number | boolean

/** How cells look. What is missing is as in a new sheet. */
export interface Look {
  /** As in every spreadsheet, such as 0.00 or d mmm. */
  format?: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  size?: number
  font?: string
  /** #rrggbb, or [5,0.4] for a color of the theme and how much lighter it is. */
  color?: string
  fill?: string
  align?: string
  valign?: string
  wrap?: boolean
  /** The lines around each cell, such as "thin #000000". */
  border?: Partial<Record<Side, string>>
}
export const sides = ['top', 'right', 'bottom', 'left'] as const
export type Side = (typeof sides)[number]

/** The size of columns or rows in pixels. */
export type Size = number | { size?: number; hidden: true }

/** A rule for the look of cells, in the words of the engine. The first one that fits wins. */
export interface Rule {
  range: string
  type: string
  look?: Look
  [detail: string]: unknown
}

/** One of the tabs. */
export interface Tab {
  /** Stays the same when the name changes. */
  id: string
  name: string
  /** Another one after rows or columns moved. Cells of two versions only fit together with the same one. */
  layout?: string
  color?: string
  hidden?: boolean
  grid?: boolean
  frozenRows?: number
  frozenColumns?: number
  columns?: Record<string, Size>
  rows?: Record<string, Size>
  merged?: string[]
  /** What is typed, by the name of the cell. */
  cells?: Record<string, Value>
  /** Formulas that fill a range, by that range. */
  arrays?: Record<string, string>
  /** An address, a file as in a note, or #Sheet1!A1 for a place in this file. */
  links?: Record<string, string>
  /** By range: cells such as A1:B2, which come first, whole rows such as 3:3, and whole columns such as C:C. */
  looks?: Record<string, Look>
  rules?: Rule[]
  filter?: { range: string; [detail: string]: unknown }
}

export interface SheetFile {
  type: 'folio-sheet'
  version: 1
  /** How numbers and dates are typed and shown, such as de. */
  locale?: string
  timezone?: string
  theme?: Record<string, string>
  names?: { name: string; formula: string; tab?: string; [detail: string]: unknown }[]
  functions?: { name: string; formula: string; tab?: string; [detail: string]: unknown }[]
  styles?: { name: string; [detail: string]: unknown }[]
  tabs: Tab[]
}

/** The part of the value is an object, as JSON means it. */
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const newId = () => crypto.randomUUID().replaceAll('-', '').slice(0, 8)

/** The locales that the engine knows. */
const locales = ['en', 'en-GB', 'de', 'fr', 'es', 'it']
/** The one of them that is closest to a language. */
export const localeFor = (language: string) =>
  locales.find((locale) => locale.toLowerCase() === language.toLowerCase()) ??
  locales.find((locale) => locale === language.split('-')[0]) ??
  'en'

/** A new sheet. */
export const emptySheet = (locale = 'en', timezone = 'UTC'): SheetFile => ({
  type: 'folio-sheet',
  version: 1,
  locale,
  timezone,
  tabs: [{ id: newId(), name: 'Sheet1' }],
})

/** Reads a file. An empty one is a new sheet, as with a canvas. */
export function parseSheet(text: string): SheetFile {
  if (!text.trim()) return emptySheet()
  let file: unknown
  try {
    file = JSON.parse(text)
  } catch (cause) {
    throw new Error('This file is not a sheet.', { cause })
  }
  if (!isObject(file) || file.type !== 'folio-sheet' || !Array.isArray(file.tabs))
    throw new Error('This file is not a sheet.')
  if (file.version !== 1) throw new Error('This sheet needs a newer version of Folio.')
  const tabs = file.tabs
    .filter(isObject)
    .filter(({ name }) => typeof name === 'string' && name) as unknown as Tab[]
  for (const tab of tabs) {
    // One that the assistant or someone else wrote can lack it.
    if (typeof tab.id !== 'string' || !tab.id) tab.id = tab.name
    for (const part of ['columns', 'rows', 'cells', 'arrays', 'links', 'looks'] as const)
      if (!isObject(tab[part])) delete tab[part]
    for (const part of ['merged', 'rules'] as const) if (!Array.isArray(tab[part])) delete tab[part]
  }
  return { ...(file as unknown as SheetFile), tabs: tabs.length ? tabs : emptySheet().tabs }
}

const isEmpty = (value: unknown) =>
  value === undefined || (typeof value === 'object' && value !== null && !Object.keys(value).length)

// Down to the cells, everything has a line of its own.
const lines = 4
function print(value: unknown, depth: number): string {
  if (depth > lines || typeof value !== 'object' || value === null) return JSON.stringify(value)
  const indent = '  '.repeat(depth)
  // A look without anything says that a cell is plain in a column that isn't.
  const parts = Array.isArray(value)
    ? value.map((part) => print(part, depth + 1))
    : Object.entries(value)
        .filter(([, part]) => part !== undefined && (depth === lines || !isEmpty(part)))
        .map(([name, part]) => `${JSON.stringify(name)}: ${print(part, depth + 1)}`)
  const [open, close] = Array.isArray(value) ? '[]' : '{}'
  return `${open}\n${parts.map((part) => indent + part).join(',\n')}\n${'  '.repeat(depth - 1)}${close}`
}

export const printSheet = (file: SheetFile) => print(file, 1) + '\n'
