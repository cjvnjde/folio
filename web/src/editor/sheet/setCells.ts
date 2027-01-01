import { placeAt } from './places'
import { cellName, rangeAt } from './range'
import { parseSheet, printSheet, type Tab, type Value } from './sheetFile'

/** What HTML writes into a sheet. A cell with null or an empty text is cleared. */
export type NewCells = Record<string, Value | null>

const order = (name: string) => {
  const range = rangeAt(name)
  return range ? [range.top, range.left] : [Infinity, Infinity]
}
const sorted = (cells: NonNullable<Tab['cells']>) =>
  Object.fromEntries(
    Object.entries(cells)
      .map(([name, value]) => ({ name, value, at: order(name) }))
      .sort(({ at: a }, { at: b }) => a[0] - b[0] || a[1] - b[1])
      .map(({ name, value }) => [name, value]),
  )

/**
 * Writes values into the text of a sheet, by places such as B2 or Trip!B2, as if someone typed
 * them. A formula stays a text, so HTML can't look into other files with one.
 */
export function setCells(text: string, cells: NewCells) {
  const file = parseSheet(text)
  const names = file.tabs.map(({ name }) => name)
  for (const [place, value] of Object.entries(cells)) {
    const found = placeAt(place, names)
    if (!found || found.range.top !== found.range.bottom || found.range.left !== found.range.right)
      throw new Error(`There is no cell ${place} in this sheet.`)
    const tab = file.tabs[found.tab]
    const { top, left } = found.range
    const name = cellName(top, left)
    tab.cells ??= {}
    for (const range of Object.keys(tab.arrays ?? {})) {
      const area = rangeAt(range)
      if (area?.top === top && area.left === left) delete tab.arrays![range]
    }
    if (value === null || value === '') delete tab.cells[name]
    else tab.cells[name] = typeof value === 'string' && /^\s*=/.test(value) ? `'${value}` : value
  }
  for (const tab of file.tabs) if (tab.cells) tab.cells = sorted(tab.cells)
  return printSheet(file)
}
