import { useEffect, useEffectEvent, useMemo } from 'react'
import { MessageCircle } from 'lucide-react'
import { useKeys } from '../../ui/commands'
import { keyOfCell, type MarkedCell } from '../files/cellParts'
import { useFileProps, type FilePlace } from '../parts/fullView'
import { usePartMarks } from '../parts/partMarks'
import { Tool } from '../parts/ToolButtons'
import type { OpenDocument } from './DocumentPage'
import { cellAt, partAt, placeOfCell } from './documentPlace'
import { DocumentTools } from './DocumentTools'
import { cellWith, type Found } from './documentWords'
import { Sheets } from './Sheets'
import { useArrivals } from './useArrivals'
import { useDocumentSearch } from './useDocumentSearch'
import { useWorkbookPlace } from './useWorkbookPlace'

const cellOf = ({ from, to }: Found) => ({ row: from, column: to + 1, quiet: true })

/** An Excel file, to read and search. */
export function WorkbookPage({ page, entry, view }: OpenDocument) {
  const { id } = entry
  const { parts } = view
  const { onFilePassage, comments } = useFileProps(page)
  const { shown: keysOf } = useKeys()
  const { at, chosen: cell, shown, table, goTo, turnTo, goBack, choose } = useWorkbookPlace(id, view)
  const show = (match: Found) => goTo(match.part, cellOf(match))
  const search = useDocumentSearch({ page, view, at, show })
  useArrivals(page, id, view, {
    goBack,
    go({ words, searched, find, ...place }: FilePlace) {
      let part = partAt(view, place)
      const cell = cellAt(view, part ?? at, place.place)
      const match = !cell && words ? cellWith(view, { words, searched }, part) : undefined
      part ??= match ? match.part : cell && at
      if (part !== undefined) goTo(part, cell ?? (match && cellOf(match)))
      if (find !== undefined) search.open(find, part)
    },
  })
  useEffect(() => {
    page.look({ page: at + 1, selected: cell && placeOfCell(view, at, cell).place })
  }, [page, view, at, cell])

  // What the chat points at, and what someone looks for.
  const { parts: pointed } = usePartMarks()
  const marked = useMemo(
    () =>
      pointed.flatMap((part): MarkedCell[] => {
        const isHere = part.file === id && part.quote && part.page === at + 1
        const cell = isHere ? cellAt(view, at, part.place) : undefined
        return cell ? [{ ...cell, part }] : []
      }),
    [pointed, id, view, at],
  )
  const matches = search.search?.matches
  const found = useMemo(
    () =>
      matches?.length
        ? new Set(matches.filter(({ part }) => part === at).map(({ from, to }) => keyOfCell(from, to + 1)))
        : undefined,
    [matches, at],
  )

  const asks = !!(comments && onFilePassage)
  const words = cell && parts[at].rows?.[cell.row]?.cells[cell.column - 1]?.trim()
  function ask() {
    if (!asks || !words) return false
    onFilePassage({ from: 0, to: 0, quote: words, file: id, ...placeOfCell(view, at, cell) })
    return true
  }
  const quote = useEffectEvent(ask)
  useEffect(() => {
    page.quote = () => quote()
  }, [page])
  return (
    <>
      <DocumentTools page={page} entry={entry} search={search}>
        {asks && (
          <Tool
            name="Add to chat"
            keys={keysOf('chat')}
            icon={<MessageCircle />}
            disabled={!words}
            act={ask}
          />
        )}
      </DocumentTools>
      <Sheets
        parts={parts}
        at={at}
        turn={turnTo}
        table={table}
        marked={marked}
        shown={shown}
        found={found}
        onCell={choose}
      />
    </>
  )
}
