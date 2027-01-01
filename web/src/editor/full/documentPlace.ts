import type { DocumentPart, DocumentView } from '../../api'
import type { Cell } from '../files/cellParts'

// Where something is in an Office file or an e-book, in the words of the program that made it. A
// slide, a chapter and a sheet have a number, and a part of a Word file only has its heading.

const units = { docx: 'Part', xlsx: 'Sheet', pptx: 'Slide', epub: 'Chapter' }

export const nameOf = (format: DocumentView['format'], { name }: DocumentPart, at: number) =>
  name || `${units[format]} ${at + 1}`

/** The place of words in a part, from 0. */
export function placeOf({ format, parts }: DocumentView, at: number) {
  if (format !== 'docx') return { page: at + 1, place: `${units[format].toLowerCase()} ${at + 1}` }
  const { name } = parts[at]
  return name ? { place: `below “${name}”` } : {}
}

/** The place of a cell. Its row counts the ones that have something in them, from 0. */
export function placeOfCell({ parts }: DocumentView, at: number, { row, column }: Cell) {
  const { name, rows, columns } = parts[at]
  return { page: at + 1, place: `sheet ${name}, cell ${columns![column - 1]}${rows![row].number}` }
}

/** The cell of a place, also of one that has only its name, such as "B7". */
export function cellAt({ parts }: DocumentView, at: number, place = ''): Cell | undefined {
  const [, letters, number] = /(?:^|, cell )([A-Z]+)(\d+)$/.exec(place) ?? []
  const { rows = [], columns = [] } = parts[at] ?? {}
  const column = columns.indexOf(letters) + 1
  const row = rows.findIndex((row) => row.number === Number(number))
  return column && row >= 0 ? { row, column } : undefined
}

/** Which part a place is in, from 0, if it says so. */
export function partAt({ parts }: DocumentView, { page, place }: { page?: number; place?: string }) {
  if (page) return page <= parts.length ? page - 1 : undefined
  const [, heading, sheet] = /^(?:below “([^]*)”|sheet ([^]*), cell [A-Z]+\d+)$/.exec(place ?? '') ?? []
  const named = heading ?? sheet
  const at = named ? parts.findIndex(({ name }) => name === named) : -1
  return at < 0 ? undefined : at
}
