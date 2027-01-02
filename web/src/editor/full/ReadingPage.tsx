import { useCallback, useEffect, useEffectEvent, useRef, useSyncExternalStore } from 'react'
import { ArrowLeft, ArrowRight, MessageCircle } from 'lucide-react'
import type { DocumentView } from '../../api'
import { useKeys } from '../../ui/commands'
import { basename } from '../../vault/paths'
import { holdBottomSpace } from '../parts/bottomHold'
import { useFileProps, type FilePlace } from '../parts/fullView'
import { lightInChat } from '../parts/partMarks'
import { ContentsMenu, ContentsSide } from './DocumentContents'
import { partUnder, useDocumentMarks } from './documentMarks'
import type { OpenDocument } from './DocumentPage'
import { PartText, SlideSheet } from './documentParts'
import { useDocumentPictures, type DocumentPictures } from './documentPictures'
import { keysOfParts, nameOf, partAt, placeOf } from './documentPlace'
import { DocumentTools } from './DocumentTools'
import { partWith, textsOf, type Found } from './documentWords'
import { SelectionTools, usePicked } from './SelectionTools'
import { useArrivals } from './useArrivals'
import { useDocumentSearch } from './useDocumentSearch'
import { spaceBelow, useReadingPlace } from './useReadingPlace'

/** Below this width of the page, the list beside it has no room. */
const narrowest = 760

function useNarrow(element: HTMLElement) {
  const watch = useCallback(
    (update: () => void) => {
      const observer = new ResizeObserver(update)
      observer.observe(element)
      return () => observer.disconnect()
    },
    [element],
  )
  return useSyncExternalStore(watch, () => element.clientWidth <= narrowest)
}

/** A Word file, slides or an e-book, to read and search. */
export function ReadingPage({ page, entry, view }: OpenDocument) {
  const { id } = entry
  const { format, parts } = view
  const { onFilePassage, comments } = useFileProps(page)
  const { titled } = useKeys()
  const narrow = useNarrow(page.element)
  // A Word file is one text, and slides are below each other where the page is narrow.
  const paged = format === 'epub' || (format === 'pptx' && !narrow)
  const beside = !narrow && parts.length > 1 && format !== 'docx'
  const pictures = useDocumentPictures(id, view)
  const marks = useRef<HTMLDivElement>(null)
  const place = useReadingPlace({ page, id, view, paged, pictures })
  const { main, text, at, goBack, goTo, turnTo } = place
  useEffect(() => holdBottomSpace(main.current!, text.current!), [main, text])
  const show = (match: Found) => goTo({ part: match.part, found: match })
  const search = useDocumentSearch({ page, view, at, show, forget: place.forget })
  useArrivals(page, id, view, {
    goBack,
    go({ words, searched, find, ...place }: FilePlace) {
      const sought = words ? { words, searched } : undefined
      // Its heading can be another one now.
      const part = partAt(view, place) ?? (sought && partWith(textsOf(view), sought))
      if (part !== undefined) goTo({ part, sought })
      if (find !== undefined) search.open(find, part)
    },
  })
  const only = paged ? at : undefined
  const { search: looked } = search
  useDocumentMarks(text, marks, { id, view, search: looked, sought: place.sought, only, narrow, pictures })
  useEffect(() => {
    // A Word file has no pages here, and none for the assistant.
    if (format !== 'docx') page.look({ page: at + 1, selected: undefined })
  }, [page, format, at])

  // What is selected can go to the chat.
  const asks = !!(comments && onFilePassage)
  function ask({ quote, part }: { quote: string; part: HTMLElement }) {
    getSelection()?.removeAllRanges()
    onFilePassage!({ from: 0, to: 0, quote, file: id, ...placeOf(view, Number(part.dataset.partAt)) })
    // The chat floats over the page and grows with it. It has its new size after that.
    requestAnimationFrame(() => requestAnimationFrame(uncover))
  }
  function uncover() {
    const { current } = main
    const box = marks.current?.querySelector('.part-box:last-child')
    if (!current || !box) return
    const free = current.getBoundingClientRect().bottom - spaceBelow(current) - 16
    const { bottom } = box.getBoundingClientRect()
    if (bottom > free) current.scrollBy({ top: bottom - free })
  }
  const picked = usePicked(
    page,
    text,
    (selection) => {
      const quote = selection.toString().trim()
      const start = selection.getRangeAt(0).startContainer
      const element = start instanceof Element ? start : start.parentElement
      const part = element?.closest<HTMLElement>('[data-part-at]')
      return quote && part ? { quote, part } : undefined
    },
    asks ? ask : undefined,
    view,
  )

  // The keys that turn the pages, where nothing else needs them.
  const press = useEffectEvent((event: KeyboardEvent) => {
    const { key, target } = event
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (!paged || target instanceof HTMLInputElement) return
    const slides = format === 'pptx'
    if (key === 'ArrowRight' || (slides && ['ArrowDown', 'PageDown'].includes(key))) turnTo(at + 1)
    else if (key === 'ArrowLeft' || (slides && ['ArrowUp', 'PageUp'].includes(key))) turnTo(at - 1)
    else return
    event.preventDefault()
  })
  useEffect(() => {
    page.element.addEventListener('keydown', (event) => press(event), { signal: page.signal })
  }, [page])

  return (
    <>
      <DocumentTools page={page} entry={entry} search={search}>
        {!beside && <ContentsMenu view={view} at={at} turnTo={turnTo} text={main} />}
      </DocumentTools>
      <div className={'doc' + (beside ? ' has-side' : '')} data-format={format}>
        {beside && pictures && <ContentsSide view={view} at={at} turnTo={turnTo} pictures={pictures} />}
        <div
          className="doc-main"
          ref={main}
          tabIndex={0}
          role="group"
          aria-label={basename(entry.path)}
          onPointerMove={({ clientX, clientY }) => lightInChat(partUnder(marks.current!, clientX, clientY))}
          onPointerLeave={() => lightInChat()}
        >
          <div className="doc-text" ref={text}>
            {pictures && <Parts view={view} only={only} turnTo={turnTo} pictures={pictures} />}
            <div className="doc-marks" ref={marks} data-beside />
          </div>
        </div>
      </div>
      {picked && asks && (
        <SelectionTools page={page} rect={picked.rect}>
          <button
            type="button"
            title={titled('Add to chat', 'chat')}
            aria-label="Add to chat"
            onClick={() => ask(picked.what)}
          >
            <MessageCircle /> Chat
          </button>
        </SelectionTools>
      )}
    </>
  )
}

/** The text itself: all parts below each other, or only one. */
function Parts({
  view,
  only,
  turnTo,
  pictures,
}: {
  view: DocumentView
  only?: number
  turnTo: (part: number) => void
  pictures: DocumentPictures
}) {
  const { format, parts } = view
  const keys = keysOfParts(view)
  const shown = only === undefined ? [...parts.keys()] : [only]
  if (format === 'pptx')
    return shown.map((at) => (
      <SlideSheet key={keys[at]} part={parts[at]} number={at + 1} pictures={pictures} />
    ))
  const title = (part: number) => nameOf(format, parts[part], part)
  return (
    <div className="doc-read">
      {shown.map((at) => (
        <div key={keys[at]} data-part-at={at}>
          <PartText className="fr-widget" html={parts[at].html} pictures={pictures} />
        </div>
      ))}
      {format === 'epub' && only !== undefined && (
        <div className="doc-turn" data-beside>
          {only > 0 && (
            <button type="button" onClick={() => turnTo(only - 1)}>
              <ArrowLeft /> <span>{title(only - 1)}</span>
            </button>
          )}
          {only < parts.length - 1 && (
            <button type="button" onClick={() => turnTo(only + 1)}>
              <span>{title(only + 1)}</span> <ArrowRight />
            </button>
          )}
        </div>
      )}
    </div>
  )
}
