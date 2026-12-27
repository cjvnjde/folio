import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import type { Vault } from '../../sync/types'
import { basename } from '../../vault/paths'
import { Opening } from '../parts/Opening'
import type { Cell, MarkedCell } from './cellParts'
import { FileTable } from './FileTable'
import { TableFile } from './tableFile'
import { readText } from './textFile'

interface Props extends Pick<Vault, 'assetURL' | 'editAsset'> {
  entry: Entry
  onError: (message: string) => void
  onOpen?: (table: TableFile) => void
  /** Gets the cell that has the focus, by its row and column from 1. The names are in row 0. */
  onCell?: (row: number, column: number) => void
  /** The cells that the chat points at. */
  marked?: MarkedCell[]
  /** The cell to go to. */
  shown?: Cell
}

/** A table file on a page of its own, or over the page of a note. */
export function OpenTable({
  entry,
  assetURL,
  editAsset,
  onError,
  onOpen,
  onCell,
  marked,
  shown: cell,
}: Props) {
  const { id, path, hash } = entry
  const [file, setFile] = useState<TableFile>()
  const shown = useRef<TableFile>(undefined)
  const [problem, setProblem] = useState('')
  const isOpen = useEffectEvent((table: TableFile) => onOpen?.(table))
  const report = useEffectEvent((message: string) => onError(message))
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    readText(id, assetURL, signal).then(
      (text) => {
        if (shown.current) return shown.current.show(text)
        const table = new TableFile(text, {
          tabs: /\.tsv$/i.test(path),
          save: (change) => editAsset(id, async (now) => change(now)),
          onError: (message) => report(message),
        })
        shown.current = table
        setFile(table)
        isOpen(table)
      },
      (error: unknown) => signal.aborted || setProblem(errorMessage(error)),
    )
    return () => controller.abort()
  }, [id, path, hash, assetURL, editAsset])
  if (file)
    return <FileTable file={file} name={basename(path)} onCell={onCell} marked={marked} shown={cell} />
  return <Opening problem={problem} />
}
