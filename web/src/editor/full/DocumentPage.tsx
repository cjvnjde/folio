import { useEffect, useEffectEvent, useState } from 'react'
import { getDocumentView, statusOf, type DocumentView, type Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { useContent } from '../../sync/useContent'
import { useFileProps, type FullView } from '../parts/fullView'
import { FullTools } from '../parts/FullTools'
import { Opening } from '../parts/Opening'
import { ReadingPage } from './ReadingPage'
import { WorkbookPage } from './WorkbookPage'
import './documentPage.css'

/** An Office file or an e-book whose content is there. */
export interface OpenDocument {
  page: FullView
  entry: Entry
  view: DocumentView
}

/** What is in the file, as the server reads it. It stays until the next content is there. */
function useDocumentView(page: FullView, entry: Entry) {
  const content = useContent(entry)
  const [opened, setOpened] = useState<{ id: number; view: DocumentView }>()
  const [problem, setProblem] = useState('')
  const [turn, setTurn] = useState(0)
  const { onError } = useFileProps(page)
  const failed = useEffectEvent((error: unknown) => {
    const isComing = statusOf(error) === 404
    setProblem(isComing ? 'This file opens here as soon as the server has it.' : errorMessage(error))
    // The last content stays on the page, and nothing there tells that there is another one.
    if (opened && statusOf(error) && !isComing) onError(errorMessage(error))
  })
  useEffect(() => {
    const ended = new AbortController()
    getDocumentView(content.id, ended.signal).then(
      (view) => {
        setProblem('')
        setOpened((last) => ({ id: (last?.id ?? 0) + 1, view }))
      },
      (error: unknown) => ended.signal.aborted || failed(error),
    )
    return () => ended.abort()
  }, [content, turn])
  // The server can have it by now, or be there again.
  const again = useEffectEvent(() => {
    if (problem) setTurn((turn) => turn + 1)
  })
  useEffect(() => again(), [entry.revision])
  useEffect(() => {
    const retry = () => again()
    addEventListener('online', retry)
    return () => removeEventListener('online', retry)
  }, [])
  return { opened, problem }
}

/** An Office file or an e-book, to read and search. */
export function DocumentPage({ page, entry }: { page: FullView; entry: Entry }) {
  const { opened, problem } = useDocumentView(page, entry)
  if (!opened)
    return (
      <>
        <Opening problem={problem} />
        <FullTools label="File tools" page={page} />
      </>
    )
  const { id, view } = opened
  const Page = view.format === 'xlsx' ? WorkbookPage : ReadingPage
  return <Page key={id} page={page} entry={entry} view={view} />
}
