import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { isolateHistory, undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import {
  ChevronLeft,
  ChevronRight,
  CornerUpLeft,
  Highlighter,
  MessageCircle,
  Search,
  SquareDashedMousePointer,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { partKey, type Quoted } from '../../markdown/passages'
import { useContent } from '../../sync/useContent'
import { useKeys } from '../../ui/commands'
import { forInputMethod } from '../../ui/inputMethod'
import { largestPdf } from '../../vault/fileTypes'
import type { FilePlace, FullView } from '../parts/fullView'
import { tooLarge } from '../parts/blockTools'
import { FileSearch, FullTools, ToolGroup } from '../parts/FullTools'
import { Opening } from '../parts/Opening'
import { dragFrame } from '../parts/partFrames'
import { lightInChat, partMarks, usePartMarks, watchParts } from '../parts/partMarks'
import { Tool } from '../parts/ToolButtons'
import { historyCommand } from '../tables/tableGrid'
import { openPaper, type Matches, type Paper, type PickedQuote } from './paper'
import { addQuote, placeOfQuote, quotesFrom, removalOfQuote, type PaperQuote } from './paperQuotes'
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
    const { rect } = picked!
    getSelection()?.removeAllRanges()
    // The note has these words already.
    if (placeOfQuote(page.note.state, id, words, around)) return setTools({ rect, quote: words })
    paper!.choose(words)
    addQuote(page.note, entry, words, around)
    added.current++
    setTools({ rect, quote: words, added: true })
  }
  // What can be done with a quote of the note that is pressed, or that was just added.
  const [tools, setTools] = useState<{ rect: DOMRect; quote: PaperQuote; added?: boolean }>()
  const removal = tools && !tools.added && removalOfQuote(page.note.state, id, tools.quote, around)
  function remove() {
    if (!removal) return
    page.note.dispatch({
      changes: removal,
      annotations: isolateHistory.of('full'),
      userEvent: 'delete',
    })
    added.current++
    setTools(undefined)
  }
  function takeBack() {
    added.current--
    undo(page.note)
    setTools(undefined)
  }
  async function showQuote(quote: PaperQuote) {
    setTools(undefined)
    const { note } = page
    if (!(await page.leave())) return
    const place = placeOfQuote(note.state, id, quote, around)
    if (!place) return
    note.dispatch({
      selection: { anchor: place.from, head: place.to },
      effects: EditorView.scrollIntoView(place.from, { y: 'center' }),
    })
  }
  useEffect(() => {
    if (!tools?.added) return
    const timer = setTimeout(() => setTools(undefined), 6000)
    return () => clearTimeout(timer)
  }, [tools])

  // What the chat points at is marked too. The mouse on it lights it in the chat.
  const { parts } = usePartMarks()
  const own = useMemo(() => parts.filter(({ file }) => file === id), [parts, id])
  const known = useRef<Set<string>>(undefined)
  useEffect(() => {
    if (!paper) return
    paper.point(own)
    const keys = new Set(own.filter(({ sent }) => !sent).map(partKey))
    const [added] = known.current ? [...keys].filter((key) => !known.current!.has(key)) : []
    known.current = keys
    if (added) paper.uncover(added)
  }, [paper, own])
  useEffect(() => {
    if (!paper) return
    const light = () => paper.light(partMarks().onPage)
    return watchParts(light)
  }, [paper])

  // The next press draws a frame around a part of a page.
  const [framing, setFraming] = useState(false)
  const pressed = useEffectEvent((event: PointerEvent) => {
    const { target } = event
    if (!(target as Element).closest('.full-picked')) setTools(undefined)
    if (!framing || event.button !== 0) return
    const area = (target as Element).closest<HTMLElement>('.page')
    if (!area) return
    event.preventDefault()
    event.stopPropagation()
    void dragFrame(area, event).then((frame) => {
      if (!frame) return
      setFraming(false)
      point({ page: Number(area.dataset.pageNumber), frame })
    })
  })
  const clicked = useEffectEvent((event: MouseEvent) => {
    if (!paper || framing || !getSelection()?.isCollapsed || (event.target as Element).closest('a')) return
    const { rect, quote } = paper.at(event.target, event.clientX, event.clientY)?.quote ?? {}
    if (rect && quote) setTools({ rect, quote })
  })
  const pointed = useEffectEvent((event: PointerEvent) => {
    if (!paper || event.pointerType === 'touch' || event.buttons) return
    const mark = paper.at(event.target, event.clientX, event.clientY)
    lightInChat(mark?.part && partKey(mark.part))
    host.current!.classList.toggle('is-on-quote', !!mark?.quote)
  })
  const scrolled = useEffectEvent(() => setTools(undefined))
  useEffect(() => {
    const ended = new AbortController()
    const options = { capture: true, signal: ended.signal }
    const element = host.current!
    element.addEventListener('pointerdown', (event) => pressed(event), options)
    element.addEventListener('click', (event) => clicked(event), options)
    element.addEventListener('pointermove', (event) => pointed(event), options)
    element.addEventListener('pointerleave', () => lightInChat(), { signal: ended.signal })
    element.addEventListener('scroll', () => scrolled(), { ...options, passive: true })
    return () => ended.abort()
  }, [])
  const { comments, onFilePassage } = props
  function point(part: Pick<Quoted, 'page' | 'frame'> & { quote?: string }) {
    setTools(undefined)
    onFilePassage!({ from: 0, to: 0, quote: '', file: id, ...part })
  }
  function ask(picked: PickedQuote) {
    const { words, page: at } = picked
    paper!.choose(picked)
    getSelection()?.removeAllRanges()
    point({ quote: words, page: at })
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
    if (event.key === 'Escape' && (framing || tools)) {
      event.preventDefault()
      event.stopPropagation()
      setFraming(false)
      return setTools(undefined)
    }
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
        className={framing ? 'full-paper is-framing' : 'full-paper'}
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
          {asks && (
            <Tool
              name="Frame an area"
              icon={<SquareDashedMousePointer />}
              pressed={framing}
              act={() => {
                getSelection()?.removeAllRanges()
                setFraming(!framing)
              }}
            />
          )}
          <Tool name="Find in PDF" keys={shown('find')} icon={<Search />} act={find} />
        </ToolGroup>
      </FullTools>
      {picked && (
        <SelectionTools page={page} rect={picked.rect}>
          <button type="button" title="Mark it and quote it in the note" onClick={() => quote(picked.what)}>
            <Highlighter /> Highlight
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
      {!picked && tools && (
        <SelectionTools page={page} rect={tools.rect} label="Quote of the note">
          {tools.added ? (
            <>
              <span role="status">In your note</span>
              <button type="button" onClick={() => void showQuote(tools.quote)}>
                Show
              </button>
              <button type="button" onClick={takeBack}>
                Undo
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => void showQuote(tools.quote)}>
                <CornerUpLeft /> Show in note
              </button>
              {asks && (
                <button
                  type="button"
                  aria-label="Add to chat"
                  onClick={() => point({ quote: tools.quote.words, page: tools.quote.page ?? current })}
                >
                  <MessageCircle /> Chat
                </button>
              )}
              {removal && (
                <button
                  type="button"
                  aria-label="Remove from the note"
                  title="Remove from the note"
                  onClick={remove}
                >
                  <Trash2 />
                </button>
              )}
            </>
          )}
        </SelectionTools>
      )}
    </>
  )
}
