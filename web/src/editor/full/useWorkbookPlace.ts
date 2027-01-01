import { useState } from 'react'
import type { DocumentView } from '../../api'
import type { Cell } from '../files/cellParts'
import { keepPlace, keptPart } from './keptPlace'

/** A cell to go to. With `quiet`, the focus stays where it is. */
type ShownCell = Cell & { quiet?: boolean }

/** Where someone is in a workbook: the sheet that shows, and the cell that is chosen there. */
export function useWorkbookPlace(id: string, { parts }: DocumentView) {
  const [at, setAt] = useState(() => keptPart(id, parts.length)?.part ?? 0)
  // Another sheet can have fewer rows and columns.
  const [chosen, setChosen] = useState<Cell & { part: number }>()
  const [shown, setShown] = useState<ShownCell>()
  function goTo(part: number, cell?: ShownCell) {
    setAt(part)
    setShown(cell)
  }
  /** Takes the choice of the reader, which all devices keep. */
  function turnTo(part: number) {
    goTo(part)
    setChosen(undefined)
    keepPlace(id, part + 1, 0)
  }
  /** Goes to the sheet that was left. */
  function goBack() {
    const kept = keptPart(id, parts.length)
    if (kept) setAt(kept.part)
  }
  const choose = (row: number, column: number) => setChosen(column ? { part: at, row, column } : undefined)
  return { at, cell: chosen?.part === at ? chosen : undefined, shown, goTo, turnTo, goBack, choose }
}
