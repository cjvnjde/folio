import { useState } from 'react'
import type { DocumentView } from '../../api'
import { keyOfCell, type Cell } from '../files/cellParts'
import type { ShownCell } from '../files/FileTable'
import { cellAt, placeOfCell, samePart } from './documentPlace'
import { keepPlace, keptPart } from './keptPlace'

interface Place {
  /** What the numbers below are for. */
  view: DocumentView
  /** The sheet that shows, from 0. */
  at: number
  /** The cell that is chosen in it. */
  chosen?: Cell
  /** The cell to go to. */
  shown?: ShownCell
  /** Counts the tables. Each sheet has one of its own, and nothing else takes a choice back. */
  table: number
}

/** The same place in new content. A chosen cell is the one with its name, such as B7. */
function inNewContent({ view: last, at, chosen, table }: Place, view: DocumentView): Place {
  const sheet = samePart(last, view, at)
  const isGone = sheet === undefined
  const cell = chosen && !isGone ? cellAt(view, sheet, placeOfCell(last, at, chosen).place) : undefined
  const isMoved = cell && keyOfCell(cell.row, cell.column) !== keyOfCell(chosen!.row, chosen!.column)
  return {
    view,
    at: sheet ?? 0,
    chosen: cell,
    shown: isMoved ? { ...cell, stays: true } : undefined,
    table: isGone || (chosen && !cell) ? table + 1 : table,
  }
}

/** Where someone is in a workbook: the sheet that shows, and the cell that is chosen there. */
export function useWorkbookPlace(id: string, view: DocumentView) {
  const { length } = view.parts
  const [last, setPlace] = useState<Place>(() => ({ view, at: keptPart(id, length)?.part ?? 0, table: 0 }))
  const place = last.view === view ? last : inNewContent(last, view)
  if (place !== last) setPlace(place)
  function goTo(at: number, shown?: ShownCell) {
    setPlace((place) =>
      at === place.at ? { ...place, shown } : { view: place.view, at, shown, table: place.table + 1 },
    )
  }
  /** Takes the choice of the reader, which all devices keep. */
  function turnTo(part: number) {
    goTo(part)
    keepPlace(id, part + 1, 0)
  }
  /** Goes to the sheet that was left. */
  function goBack() {
    const kept = keptPart(id, length)
    if (kept) goTo(kept.part)
  }
  const choose = (row: number, column: number) =>
    setPlace((place) => ({ ...place, chosen: column ? { row, column } : undefined }))
  return { ...place, goTo, turnTo, goBack, choose }
}
