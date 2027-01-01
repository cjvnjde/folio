// Names of cells and ranges, such as A1, A1:B2, C:D and 3:5.

export const lastRow = 1_048_576
export const lastColumn = 16_384

export interface Range {
  top: number
  left: number
  bottom: number
  right: number
}

export function columnName(column: number) {
  let name = ''
  for (; column > 0; column = Math.floor((column - 1) / 26))
    name = String.fromCharCode(65 + ((column - 1) % 26)) + name
  return name
}
const columnAt = (name: string) =>
  Array.from(name.toUpperCase()).reduce((column, letter) => column * 26 + letter.charCodeAt(0) - 64, 0)

export const cellName = (row: number, column: number) => columnName(column) + row

export function rangeName({ top, left, bottom, right }: Range) {
  if (top === 1 && bottom === lastRow) return `${columnName(left)}:${columnName(right)}`
  if (left === 1 && right === lastColumn) return `${top}:${bottom}`
  const first = cellName(top, left)
  return top === bottom && left === right ? first : `${first}:${cellName(bottom, right)}`
}

const end = /^\$?([a-z]{1,3})?\$?([1-9]\d{0,6})?$/i
/** The range with a name, if it is one. */
export function rangeAt(name: string): Range | undefined {
  const [from, to = from, more] = name.trim().split(':')
  const [a, b] = [end.exec(from), end.exec(to)]
  if (more !== undefined || !a || !b || !a[0] || !b[0]) return
  // Only C:D and 3:5 can go without the other half.
  if (!a[1] !== !b[1] || !a[2] !== !b[2] || ((!a[1] || !a[2]) && !name.includes(':'))) return
  const columns = a[1] ? [columnAt(a[1]), columnAt(b[1])] : [1, lastColumn]
  const rows = a[2] ? [Number(a[2]), Number(b[2])] : [1, lastRow]
  const range = {
    top: Math.min(...rows),
    left: Math.min(...columns),
    bottom: Math.max(...rows),
    right: Math.max(...columns),
  }
  if (range.right <= lastColumn && range.bottom <= lastRow) return range
}

export const isIn = ({ top, left, bottom, right }: Range, row: number, column: number) =>
  row >= top && row <= bottom && column >= left && column <= right

/** What the engine calls an area. */
export const areaOf = (sheet: number, { top, left, bottom, right }: Range) => ({
  sheet,
  row: top,
  column: left,
  width: right - left + 1,
  height: bottom - top + 1,
})

/**
 * Covers cells with rectangles of the same kind, from the top left. The cells come as row, column
 * and kind, in any order.
 */
export function cover(cells: Iterable<[row: number, column: number, kind: string]>) {
  const kinds = new Map<number, string>()
  for (const [row, column, kind] of cells) kinds.set(row * lastColumn + column - 1, kind)
  const found: [Range, string][] = []
  for (const at of Float64Array.from(kinds.keys()).sort()) {
    const kind = kinds.get(at)
    if (kind === undefined) continue
    const left = at % lastColumn
    let width = 1
    while (left + width < lastColumn && kinds.get(at + width) === kind) width++
    let height = 1
    const isSame = (row: number) => {
      for (let i = 0; i < width; i++) if (kinds.get(at + row * lastColumn + i) !== kind) return false
      return true
    }
    while (isSame(height)) height++
    for (let row = 0; row < height; row++)
      for (let i = 0; i < width; i++) kinds.delete(at + row * lastColumn + i)
    const top = Math.floor(at / lastColumn)
    found.push([{ top, left: left + 1, bottom: top + height - 1, right: left + width }, kind])
  }
  return found
}
