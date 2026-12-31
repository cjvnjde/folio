import type { PartMark } from '../parts/partMarks'

// A part of a table file is a cell. It has the names that a person sees for its place.

/** A cell by its row and column from 1. The names of the columns are in row 0. */
export interface Cell {
  row: number
  column: number
}
export interface MarkedCell extends Cell {
  part: PartMark
}

export const keyOfCell = (row: number, column: number) => `${row}:${column}`

const header = 'the names of the columns'

export const placeOfCell = ({ row, column }: Cell, names: string[]) =>
  `${row ? `row ${row}` : header}, column ${names[column - 1] || column}`

export function cellAt(place: string | undefined, names: string[]): Cell | undefined {
  const [, line, row, name] = place?.match(/^(row (\d+)|the names of the columns), column ([^]+)$/) ?? []
  if (!line) return
  const named = names.indexOf(name) + 1
  const column = named || Number(name)
  return column >= 1 && column <= names.length ? { row: Number(row ?? 0), column } : undefined
}
