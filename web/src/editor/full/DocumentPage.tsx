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
  const [view, setView] = useState<DocumentView>()
  const [problem, setProblem] = useState('')
  const [turn, setTurn] = useState(0)
  const { onError } = useFileProps(page)
  const failed = useEffectEvent((error: unknown) => {
    const isComing = statusOf(error) === 404
    setProblem(isComing ? 'This file opens here as soon as the server has it.' : errorMessage(error))
    // The last content stays on the page, and nothing there tells that there is another one.
    if (view && statusOf(error) && !isComing) onError(errorMessage(error))
  })
  useEffect(() => {
    const ended = new AbortController()
    getDocumentView(content.id, ended.signal).then(
      (view) => {
        setProblem('')
        setView(view)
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
  return { view, problem }
}

/** An Office file or an e-book, to read and search. */
export function DocumentPage({ page, entry }: { page: FullView; entry: Entry }) {
  const { view, problem } = useDocumentView(page, entry)
  if (!view)
    return (
      <>
        <Opening problem={problem} />
        <FullTools label="File tools" page={page} />
      </>
    )
  // It stays for new content, and with it the search, the place and the focus. Only a file that
  // became one of another kind has nothing to go on with.
  const Page = view.format === 'xlsx' ? WorkbookPage : ReadingPage
  return <Page key={view.format} page={page} entry={entry} view={view} />
}
