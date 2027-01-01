import type { Model } from '@ironcalc/wasm'
import { valuesOf } from './imports'
import { placeAt } from './places'
import { numberValue } from './values'

// What is in the cells of a range, for the HTML in a note.

/** So many cells at most, as with the tables of a note. */
const mostCells = 16_000
/** A range that is longer than this ends where its tab does, such as A:C. */
const longest = 10_000

interface RangeCells {
  /** A number, a text, true or false, or null for an empty cell. A date is 2026-11-17. */
  values: (string | number | boolean | null)[][]
  /** The same cells as they look. */
  texts: string[][]
}

/**
 * Gives the cells of ranges such as Trip!A1:B5, a named one, or "" for all of the first tab. One
 * that isn't there or is too large has none.
 */
export function cellReader(model: Model) {
  const tabs = valuesOf(model)
  const names = tabs.map(({ name }) => name)
  return (place: string): RangeCells | null => {
    const named = model.getDefinedNameList().find(({ name }) => name.toLowerCase() === place.toLowerCase())
    const address = (named?.formula ?? place).replace(/^=/, '').replaceAll('$', '')
    const found = address
      ? placeAt(address, names)
      : { tab: 0, range: { top: 1, left: 1, bottom: Infinity, right: Infinity } }
    if (!found) return null
    const { top, left, bottom, right } = found.range
    const { cells } = tabs[found.tab]
    const last = (end: number, start: number, axis: 0 | 1) =>
      end - start < longest ? end : cells.reduce((most, cell) => Math.max(most, cell[axis]), 0)
    const height = Math.max(0, last(bottom, top, 0) - top + 1)
    const width = Math.max(0, last(right, left, 1) - left + 1)
    if (width * height > mostCells) return null
    const values: RangeCells['values'] = Array.from({ length: height }, () => Array(width).fill(null))
    const texts = Array.from({ length: height }, () => Array<string>(width).fill(''))
    if (!width || !height) return { values, texts }

    const sheet = model.getWorksheetsProperties().findIndex(({ name }) => name === names[found.tab])
    const shown = model.getCellsBlock(sheet, top, left, width, height)
    for (const { row, column, text } of shown.texts) texts[row - top][column - left] = text
    for (const [row, column, value] of cells) {
      const [y, x] = [row - top, column - left]
      if (y < 0 || x < 0 || y >= height || x >= width) continue
      const { num_fmt } = shown.styles[shown.style_indices[y * width + x]].style
      values[y][x] = typeof value === 'number' ? numberValue(String(value), num_fmt) : value
    }
    return { values, texts }
  }
}
