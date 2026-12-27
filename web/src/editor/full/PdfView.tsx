import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { undo } from '@codemirror/commands'
import { ChevronLeft, ChevronRight, MessageCircle, Quote, Search, ZoomIn, ZoomOut } from 'lucide-react'
import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { useContent } from '../../sync/useContent'
import { useKeys } from '../../ui/commands'
import { forInputMethod } from '../../ui/inputMethod'
import { largestPdf } from '../../vault/fileTypes'
import type { FilePlace, FullView } from '../parts/fullView'
import { tooLarge } from '../parts/blockTools'
import { FileSearch, FullTools, ToolGroup } from '../parts/FullTools'
import { Opening } from '../parts/Opening'
import { Tool } from '../parts/ToolButtons'
import { historyCommand } from '../tables/tableGrid'
import { openPaper, type Matches, type Paper, type PickedQuote } from './paper'
import { addQuote, quotesFrom } from './paperQuotes'
import { SelectionTools, usePicked } from './SelectionTools'
import { useNote, useNoteText } from './useNote'

/** A PDF of the note, to read, search and quote from. */
export function PdfView({ page, entry, place }: { page: FullView; entry: Entry; place?: FilePlace }) {
  const { id } = entry
  const content = useContent(entry)
  const props = useNote(page)
  const { assetURL } = props
  const host = useRef<HTMLDivElement>(null)
  const [paper, setPaper] = useState<Paper>()
  const [problem, setProblem] = useState('')
  const [current, setCurrent] = useState(1)
  const [matches, setMatches] = useState<Matches>({ current: 0, total: 0 })
  const [query, setQuery] = useState<string>()
  const input = useRef<HTMLInputElement>(null)

  const show = useEffectEvent((number: number) => {
    setCurrent(number)
    page.look({ page: number })
  })
  const start = useRef(place)
  useEffect(() => {
    const ended = new AbortController()
    const { signal } = ended
    // The viewer fills it, and leaves its listeners there.
    const container = document.createElement('div')
    container.className = 'full-pages'
    container.tabIndex = 0
    container.append(document.createElement('div'))
    host.current!.replaceChildren(container)
    async function open() {
      if (content.size > largestPdf) throw tooLarge('PDF')
      const url = await assetURL(content.id)
      signal.throwIfAborted()
      const paper = await openPaper(container, content.id, url, signal, {
        page: show,
        matches: setMatches,
        failed: (error) => setProblem(errorMessage(error)),
      })
      show(paper.page)
      if (start.current) paper.go(start.current)
      start.current = undefined
      page.show = paper.go
      setPaper(paper)
      container.focus({ preventScroll: true })
    }
    page.show = (place) => (start.current = place)
    page.focus = () => container.focus({ preventScroll: true })
    open().catch((error: unknown) => signal.aborted || setProblem(errorMessage(error)))
    return () => {
      ended.abort()
      setPaper(undefined)
      setProblem('')
    }
  }, [page, content, assetURL])

  // What the note quotes is marked.
  const text = useNoteText(page)
  const { doc, entries } = props
  const around = useMemo(() => ({ path: doc.path, entries }), [doc.path, entries])
  useEffect(() => {
    if (paper) paper.mark(quotesFrom(page.note.state, id, around))
  }, [paper, page, id, text, around])

  const { shown, titled } = useKeys()
  const added = useRef(0)
  function quote(words: PickedQuote) {
    paper!.choose(words)
    addQuote(page.note, entry, words, around)
    added.current++
    getSelection()?.removeAllRanges()
  }
  const { comments, onFilePassage } = props
  function ask(picked: PickedQuote) {
    const { words, page: at } = picked
    paper!.choose(picked)
    getSelection()?.removeAllRanges()
    onFilePassage!({ from: 0, to: 0, quote: words, file: id, page: at })
  }
  const asks = comments && onFilePassage ? ask : undefined
  const picked = usePicked(page, host, (selection) => paper?.words(selection), asks)

  const find = () => {
    setQuery((query) => query ?? '')
    // It is there already when the search is open.
    input.current?.select()
  }
  function endSearch() {
    setQuery(undefined)
    paper?.find('')
    page.focus()
  }
  useEffect(() => {
    page.find = find
  }, [page])
  const press = useEffectEvent((event: KeyboardEvent) => {
    if (event.target instanceof HTMLInputElement) return
    // The last quote goes away again. Before that come the changes in the note itself.
    if (historyCommand(event) === undo && added.current) {
      event.preventDefault()
      added.current--
      undo(page.note)
    }
  })
  useEffect(() => {
    page.element.addEventListener('keydown', (event) => press(event), { signal: page.signal })
  }, [page])

  const pages = paper?.pages ?? 0
  return (
    <>
      <div
        className="full-paper"
        ref={host}
        role="group"
        aria-label={paper && `${pages} ${pages === 1 ? 'page' : 'pages'}`}
      />
      {(problem || !paper) && <Opening problem={problem} />}
      <FullTools
        label="PDF tools"
        page={page}
        search={
          query !== undefined && (
            <FileSearch
              label="Find in PDF"
              input={input}
              query={query}
              change={(query) => {
                setQuery(query)
                paper?.find(query)
              }}
              press={(event) => {
                if (forInputMethod(event)) return
                const { key, target } = event
                if (key === 'Escape') endSearch()
                else if (key === 'Enter' && target instanceof HTMLInputElement)
                  paper?.find(query, event.shiftKey ? 'previous' : 'next')
                else return
                event.preventDefault()
                event.stopPropagation()
              }}
              {...matches}
              previous={() => paper?.find(query, 'previous')}
              next={() => paper?.find(query, 'next')}
              close={endSearch}
            />
          )
        }
      >
        {pages > 1 && (
          <ToolGroup>
            <Tool
              name="Previous page"
              className="full-spare"
              icon={<ChevronLeft />}
              disabled={current === 1}
              act={() => paper?.turn(-1)}
            />
            <span className="full-page" aria-live="polite">
              {current} / {pages}
            </span>
            <Tool
              name="Next page"
              className="full-spare"
              icon={<ChevronRight />}
              disabled={current === pages}
              act={() => paper?.turn(1)}
            />
          </ToolGroup>
        )}
        <ToolGroup>
          <Tool name="Zoom out" className="full-spare" icon={<ZoomOut />} act={() => paper?.zoom(1 / 1.2)} />
          <Tool name="Zoom in" className="full-spare" icon={<ZoomIn />} act={() => paper?.zoom(1.2)} />
          <Tool name="Find in PDF" keys={shown('find')} icon={<Search />} act={find} />
        </ToolGroup>
      </FullTools>
      {picked && (
        <SelectionTools page={page} rect={picked.rect}>
          <button type="button" onClick={() => quote(picked.what)}>
            <Quote /> Add to note
          </button>
          {asks && (
            <button
              type="button"
              title={titled('Add to chat', 'chat')}
              aria-label="Add to chat"
              onClick={() => ask(picked.what)}
            >
              <MessageCircle /> Chat
            </button>
          )}
        </SelectionTools>
      )}
    </>
  )
}
