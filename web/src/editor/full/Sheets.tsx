import { useMemo } from 'react'
import type { DocumentPart } from '../../api'
import { Segments } from '../../ui/Segments'
import type { Cell, MarkedCell } from '../files/cellParts'
import { FileTable } from '../files/FileTable'
import { TableFile } from '../files/tableFile'

/** The sheets of a workbook, one at a time. */
export function Sheets({
  parts,
  at,
  turn,
  ...table
}: {
  parts: DocumentPart[]
  /** Which one shows, from 0. */
  at: number
  turn: (at: number) => void
  onCell: (row: number, column: number) => void
  marked: MarkedCell[]
  shown?: Cell & { quiet?: boolean }
  found?: Set<string>
}) {
  const { name = '', rows, more } = parts[at]
  const file = useMemo(() => rows && TableFile.of(rows.map(({ cells }) => cells)), [rows])
  const numbers = useMemo(() => rows?.map(({ number }) => number), [rows])
  return (
    <div className="full-file doc-sheets">
      {file ? (
        <FileTable key={at} file={file} name={name} numbers={numbers} {...table} />
      ) : (
        <p className="doc-empty">This sheet is empty.</p>
      )}
      {more && (
        <p className="doc-more">
          This sheet has more than is shown here. Download the file to see all of it.
        </p>
      )}
      {parts.length > 1 && (
        <div className="doc-sheet-names">
          <Segments
            label="Sheets"
            fits
            value={String(at)}
            options={parts.map(({ name, hidden }, index) => [
              String(index),
              name,
              hidden ? { title: 'Hidden in the file' } : undefined,
            ])}
            onChange={(at) => turn(Number(at))}
          />
        </div>
      )}
    </div>
  )
}
