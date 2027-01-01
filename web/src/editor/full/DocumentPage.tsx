import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { Menu } from '@base-ui/react/menu'
import { ArrowLeft, ArrowRight, Download, List, MessageCircle, Search } from 'lucide-react'
import { getDocumentView, statusOf, type DocumentView, type Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { actsSoFar } from '../../lib/ownerActs'
import { useContent } from '../../sync/useContent'
import { useKeys } from '../../ui/commands'
import { forInputMethod } from '../../ui/inputMethod'
import { MenuChoice, MenuPopup, MenuRoot } from '../../ui/MenuPopup'
import { basename } from '../../vault/paths'
import { keyOfCell, type Cell, type MarkedCell } from '../files/cellParts'
import { saveAsset } from '../media/asset'
import { useFileProps, type FilePlace, type FullView } from '../parts/fullView'
import { FileSearch, FullTools, ToolGroup } from '../parts/FullTools'
import { Opening } from '../parts/Opening'
import { lightInChat, usePartMarks } from '../parts/partMarks'
import { Tool } from '../parts/ToolButtons'
import { markDocument, partUnder } from './documentMarks'
import { PartText, Slide } from './documentParts'
import { DocumentPictures } from './documentPictures'
import { cellAt, nameOf, partAt, placeOf, placeOfCell } from './documentPlace'
import {
  cellWith,
  findInSheets,
  findInTexts,
  partWith,
  rangeIn,
  rangesOf,
  textOf,
  textOfPart,
  type Found,
  type Sought,
} from './documentWords'
import { keepPlace, keptPlace, watchPlace } from './keptPlace'
import { SelectionTools, usePicked } from './SelectionTools'
import { Sheets } from './Sheets'
import './documentPage.css'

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

/** What the chat covers of the page, and a little more. */
const spaceBelow = (element: Element) => parseFloat(getComputedStyle(element).scrollPaddingBottom) || 0

/** Where to go in the document. */
interface Target {
  /** The part, from 0. */
  part: number
  /** How far down in it, from 0 to 1. */
  down?: number
  sought?: Sought
  found?: Found
}

interface Search {
  query: string
  matches: Found[]
  current: number
  /** The part that was there when the search began. */
  start: number
}

/** So many matches before and after the current one have a color. A single letter can have very many. */
const mostColored = 2500

/** An Office file or an e-book, to read and search. */
export function DocumentPage({ page, entry }: { page: FullView; entry: Entry }) {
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
  if (opened) return <OpenDocument key={opened.id} page={page} entry={entry} view={opened.view} />
  return (
    <>
      <Opening problem={problem} />
      <FullTools label="File tools" page={page} />
    </>
  )
}

function OpenDocument({ page, entry, view }: { page: FullView; entry: Entry; view: DocumentView }) {
  const { id } = entry
  const { format, parts } = view
  const { assetURL, onError, onFilePassage, comments } = useFileProps(page)
  const { shown: keysOf, titled } = useKeys()
  const narrow = useNarrow(page.element)
  const isSheet = format === 'xlsx'
  // A Word file is one text, and slides are below each other where the page is narrow.
  const paged = format === 'epub' || isSheet || (format === 'pptx' && !narrow)
  const beside = !narrow && parts.length > 1 && (format === 'epub' || format === 'pptx')
  const [pictures, setPictures] = useState<DocumentPictures>()
  // What it draws is there at once, so nothing flashes.
  useLayoutEffect(() => {
    const pictures = new DocumentPictures(id)
    setPictures(pictures)
    return () => pictures.close()
  }, [id])

  const main = useRef<HTMLDivElement>(null)
  const text = useRef<HTMLDivElement>(null)
  const marks = useRef<HTMLDivElement>(null)
  const side = useRef<HTMLDivElement>(null)
  // The part that shows, or the one at the top.
  const [at, setAt] = useState(() => {
    const [number] = keptPlace(id)
    return number >= 1 && number <= parts.length ? number - 1 : 0
  })
  const [target, setTarget] = useState<Target>()
  // The words that something led to. They are marked until someone looks for others.
  const [sought, setSought] = useState<Sought & { part: number }>()
  // The cell that is chosen, in its sheet. Another one can have fewer rows and columns.
  const [chosen, setChosen] = useState<Cell & { part: number }>()
  const cell = chosen?.part === at ? chosen : undefined
  const [shownCell, setShownCell] = useState<Cell & { quiet?: boolean }>()

  const elementOf = (part: number) => text.current?.querySelector<HTMLElement>(`[data-part-at="${part}"]`)
  const barSpace = () => parseFloat(getComputedStyle(main.current!).scrollPaddingTop) || 0

  // It moves by itself while it goes to where it was left. That is no choice of the reader.
  const taken = useRef<number>(undefined)
  function leave(part = at) {
    if (taken.current === actsSoFar()) return
    const { current } = main
    const element = elementOf(part)
    const down =
      !current || !element
        ? 0
        : paged
          ? current.scrollTop / current.scrollHeight
          : (current.scrollTop + barSpace() - element.offsetTop) / element.offsetHeight
    keepPlace(id, part + 1, Math.max(0, down))
  }
  function goTo(target: Target) {
    setAt(target.part)
    setTarget(target)
    setSought(target.sought && { ...target.sought, part: target.part })
  }
  function turnTo(part: number) {
    if (part < 0 || part >= parts.length) return
    taken.current = undefined
    if (isSheet) {
      setAt(part)
      setChosen(undefined)
      setShownCell(undefined)
    } else goTo({ part })
    keepPlace(id, part + 1, 0)
  }
  const goBack = useEffectEvent(() => {
    const [number, down] = keptPlace(id)
    if (number < 1 || number > parts.length) return
    taken.current = actsSoFar()
    if (isSheet) setAt(number - 1)
    else goTo({ part: number - 1, down })
  })
  const go = useEffectEvent((place: FilePlace) => {
    const { words, searched, find: query } = place
    const sought = words ? { words, searched } : undefined
    let part = partAt(view, place)
    if (isSheet) {
      const cell = cellAt(view, part ?? at, place.place)
      const match = !cell && sought ? cellWith(view, sought, part) : undefined
      part ??= match ? match.part : cell && at
      if (part !== undefined) {
        setAt(part)
        setShownCell(cell ?? (match && { row: match.from, column: match.to + 1, quiet: true }))
      }
    } else {
      // Its heading can be another one now.
      part ??= sought && partWith(textsOf(view), sought)
      if (part !== undefined) goTo({ part, sought })
    }
    if (part !== undefined) taken.current = undefined
    if (query !== undefined) openSearch(query, part)
  })

  // The page got wider or narrower, and the slides are in another order now.
  const wasPaged = useRef(paged)
  const stay = useEffectEvent(() => goTo({ part: at }))
  useLayoutEffect(() => {
    if (wasPaged.current !== paged) stay()
    wasPaged.current = paged
  }, [paged])

  // Children have drawn what they have by now.
  useLayoutEffect(() => {
    const { current } = main
    const element = target && elementOf(target.part)
    if (!current || !element) return
    const { found, sought, down = 0 } = target
    const range = found
      ? rangeIn(textOf(element), found.from, found.to)
      : sought && rangesOf(textOf(element), sought)[0]
    const top = barSpace()
    if (!range) {
      current.scrollTop = paged
        ? down * current.scrollHeight
        : element.offsetTop - top + down * element.offsetHeight
      return
    }
    const area = current.getBoundingClientRect()
    const place = range.getBoundingClientRect()
    const free = area.bottom - spaceBelow(current)
    if (place.top < area.top + top || place.bottom > free)
      current.scrollTop += place.top - area.top - Math.max(top, area.height / 3)
    // Its pictures have their places from the start, so nothing moves it afterwards.
  }, [target, paged, pictures])

  useLayoutEffect(() => {
    page.focus = () => (main.current ?? page.element).focus({ preventScroll: true })
    goBack()
    page.shows((place) => go(place))
    page.takeFocus()
    const stop = watchPlace(id, () => goBack())
    return () => {
      stop()
      page.shows()
    }
  }, [page, id])
  useEffect(() => {
    // A Word file has no pages here, and none for the assistant.
    if (format === 'docx') return
    page.look({ page: at + 1, selected: isSheet && cell ? placeOfCell(view, at, cell).place : undefined })
  }, [page, view, format, isSheet, at, cell])
  useLayoutEffect(() => {
    side.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
    // It is there together with the pictures.
  }, [at, beside, pictures])

  const later = useRef(0)
  function scrolled() {
    clearTimeout(later.current)
    later.current = window.setTimeout(() => {
      const { current } = main
      if (!current) return
      if (paged) return leave()
      const top = current.scrollTop + barSpace() + 24
      let part = 0
      for (const element of text.current!.querySelectorAll<HTMLElement>('[data-part-at]'))
        if (element.offsetTop <= top) part = Number(element.dataset.partAt)
      setAt(part)
      leave(part)
    }, 150)
  }
  useEffect(() => () => clearTimeout(later.current), [])

  // Words that someone looks for.
  const [search, setSearch] = useState<Search>()
  const input = useRef<HTMLInputElement>(null)
  function showMatch(search: Search, current: number) {
    const match = search.matches[current]
    setSearch({ ...search, current })
    if (!match) return
    taken.current = undefined
    if (isSheet) {
      setAt(match.part)
      setShownCell({ row: match.from, column: match.to + 1, quiet: true })
    } else goTo({ part: match.part, found: match })
  }
  function look(query: string, start = search?.start ?? at) {
    const matches = isSheet ? findInSheets(view, query) : findInTexts(textsOf(view), query)
    // The first one from there on.
    const current = Math.max(
      0,
      matches.findIndex(({ part }) => part >= start),
    )
    showMatch({ query, matches, current, start }, current)
  }
  const step = (by: number) => {
    const total = search?.matches.length
    if (total) showMatch(search, (search.current + by + total) % total)
  }
  /** Opens the search, or looks for other words. It begins at `part`, if something went there just now. */
  function openSearch(query?: string, part?: number) {
    input.current?.select()
    setSought(undefined)
    if (query) return look(query, part)
    const empty = { query: '', matches: [], current: 0, start: part ?? at }
    setSearch((search) => (query === undefined && search) || empty)
  }
  const find = useEffectEvent((query?: string) => openSearch(query))
  useEffect(() => {
    page.find = (query) => find(query)
  }, [page])
  function endSearch() {
    setSearch(undefined)
    setSought(undefined)
    page.focus()
  }

  // What is marked in the text: found words, and what the chat points at.
  const { parts: pointed, onPage: lit } = usePartMarks()
  const asked = useMemo(() => pointed.filter(({ file, quote }) => file === id && quote), [pointed, id])
  const only = paged ? at : undefined
  const [size, setSize] = useState(0)
  useEffect(() => {
    const { current } = text
    if (!current) return
    const observer = new ResizeObserver(() => setSize((size) => size + 1))
    observer.observe(current)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!text.current || !marks.current) return
    return markDocument(text.current, marks.current, {
      found: search?.matches.slice(Math.max(0, search.current - mostColored), search.current + mostColored),
      current: search?.matches[search.current],
      sought,
      parts: asked.map((part) => ({ part, at: partAt(view, part) })),
      lit,
    })
  }, [view, only, narrow, pictures, search, sought, asked, lit, size])
  const markedCells = useMemo(
    () =>
      isSheet
        ? asked.flatMap((part): MarkedCell[] => {
            const cell = part.page === at + 1 ? cellAt(view, at, part.place) : undefined
            return cell ? [{ ...cell, part }] : []
          })
        : [],
    [isSheet, asked, view, at],
  )
  const matches = search?.matches
  const foundCells = useMemo(
    () =>
      isSheet && matches?.length
        ? new Set(matches.filter(({ part }) => part === at).map(({ from, to }) => keyOfCell(from, to + 1)))
        : undefined,
    [isSheet, matches, at],
  )

  // What is selected can go to the chat.
  const asks = !!(comments && onFilePassage)
  function ask(picked: { quote: string; page?: number; place?: string }) {
    getSelection()?.removeAllRanges()
    onFilePassage!({ from: 0, to: 0, ...picked, file: id })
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
      const part = element?.closest<HTMLElement>('[data-part-at]')?.dataset.partAt
      return quote && part ? { quote, ...placeOf(view, Number(part)) } : undefined
    },
    asks && !isSheet ? ask : undefined,
  )
  const words = isSheet && cell ? parts[at].rows?.[cell.row]?.cells[cell.column - 1]?.trim() : undefined
  function askAboutCell() {
    if (!asks || !words) return false
    onFilePassage({ from: 0, to: 0, quote: words, file: id, ...placeOfCell(view, at, cell!) })
    return true
  }
  const quoteCell = useEffectEvent(askAboutCell)
  useEffect(() => {
    if (isSheet) page.quote = () => quoteCell()
  }, [page, isSheet])

  // The keys that turn the pages, where nothing else needs them.
  const press = useEffectEvent((event: KeyboardEvent) => {
    const { key, target } = event
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (!paged || isSheet || target instanceof HTMLInputElement) return
    const slides = format === 'pptx'
    if (key === 'ArrowRight' || (slides && ['ArrowDown', 'PageDown'].includes(key))) turnTo(at + 1)
    else if (key === 'ArrowLeft' || (slides && ['ArrowUp', 'PageUp'].includes(key))) turnTo(at - 1)
    else return
    event.preventDefault()
  })
  useEffect(() => {
    page.element.addEventListener('keydown', (event) => press(event), { signal: page.signal })
  }, [page])

  async function download() {
    try {
      saveAsset(basename(entry.path), await assetURL(id))
    } catch (error) {
      onError(errorMessage(error))
    }
  }

  const listed = parts.flatMap((part, at) => (format === 'docx' && !part.level ? [] : [{ part, at }]))
  const title = (part: number) => nameOf(format, parts[part], part)
  const drawing = pictures && { pictures }
  const slide = (part: number) => (
    <section
      key={part}
      className="doc-sheet"
      data-part-at={part}
      aria-label={`Slide ${part + 1}${parts[part].hidden ? ', hidden' : ''}`}
    >
      <Slide part={parts[part]} {...drawing!} />
      {parts[part].hidden && (
        <p className="doc-more" data-beside>
          Hidden when the slides are shown
        </p>
      )}
      {parts[part].notes && (
        <PartText className="doc-notes fr-widget" html={parts[part].notes} {...drawing!} />
      )}
    </section>
  )
  return (
    <>
      <FullTools
        label="File tools"
        page={page}
        search={
          search && (
            <FileSearch
              label="Find in file"
              input={input}
              query={search.query}
              change={(query) => look(query)}
              press={(event) => {
                if (forInputMethod(event)) return
                if (event.key === 'Escape') endSearch()
                else if (event.key === 'Enter' && event.target instanceof HTMLInputElement)
                  step(event.shiftKey ? -1 : 1)
                else return
                event.preventDefault()
                event.stopPropagation()
              }}
              current={search.current + 1}
              total={search.matches.length}
              previous={() => step(-1)}
              next={() => step(1)}
              close={endSearch}
            />
          )
        }
      >
        <ToolGroup>
          {!isSheet && !beside && listed.length > 1 && (
            <MenuRoot>
              <Menu.Trigger title="Contents" aria-label="Contents">
                <List />
              </Menu.Trigger>
              <MenuPopup label="Contents" className="doc-contents" align="end" finalFocus={main}>
                <Menu.RadioGroup value={at} onValueChange={(at: number) => turnTo(at)}>
                  {listed.map(({ part: { level = 1 }, at }) => (
                    <MenuChoice key={at} value={at} style={{ paddingInlineStart: 9 + (level - 1) * 14 }}>
                      <span>{title(at)}</span>
                    </MenuChoice>
                  ))}
                </Menu.RadioGroup>
              </MenuPopup>
            </MenuRoot>
          )}
          {isSheet && asks && (
            <Tool
              name="Add to chat"
              keys={keysOf('chat')}
              icon={<MessageCircle />}
              disabled={!words}
              act={askAboutCell}
            />
          )}
          <Tool name="Find in file" keys={keysOf('find')} icon={<Search />} act={() => openSearch()} />
          {/* The menu of its own page has it. */}
          {page.note && <Tool name="Download" className="full-spare" icon={<Download />} act={download} />}
        </ToolGroup>
      </FullTools>
      {isSheet ? (
        <Sheets
          parts={parts}
          at={at}
          turn={turnTo}
          marked={markedCells}
          shown={shownCell}
          found={foundCells}
          onCell={(row, column) => setChosen(column ? { part: at, row, column } : undefined)}
        />
      ) : (
        <div className={'doc' + (beside ? ' has-side' : '')} data-format={format}>
          {beside && drawing && (
            <nav className="doc-side" ref={side} aria-label="Contents">
              {parts.map((part, index) =>
                format === 'pptx' ? (
                  <button
                    key={index}
                    type="button"
                    className={'doc-thumb' + (part.hidden ? ' is-hidden' : '')}
                    aria-current={index === at}
                    aria-label={`Slide ${index + 1}${part.name ? `: ${part.name}` : ''}`}
                    onClick={() => turnTo(index)}
                  >
                    <span inert>
                      <Slide part={part} small {...drawing} />
                    </span>
                  </button>
                ) : (
                  <button key={index} type="button" aria-current={index === at} onClick={() => turnTo(index)}>
                    <small>{index + 1}</small>
                    <span>{title(index)}</span>
                  </button>
                ),
              )}
            </nav>
          )}
          <div
            className="doc-main"
            ref={main}
            tabIndex={0}
            role="group"
            aria-label={basename(entry.path)}
            onScroll={scrolled}
            onPointerMove={({ clientX, clientY }) => lightInChat(partUnder(marks.current!, clientX, clientY))}
            onPointerLeave={() => lightInChat()}
          >
            <div className="doc-text" ref={text}>
              {drawing &&
                (format === 'pptx' ? (
                  paged ? (
                    slide(at)
                  ) : (
                    parts.map((_, index) => slide(index))
                  )
                ) : (
                  <div className="doc-read">
                    {(paged ? [at] : parts.map((_, index) => index)).map((index) => (
                      <div key={index} data-part-at={index}>
                        <PartText className="fr-widget" html={parts[index].html} {...drawing} />
                      </div>
                    ))}
                    {format === 'epub' && (
                      <div className="doc-turn" data-beside>
                        {at > 0 && (
                          <button type="button" onClick={() => turnTo(at - 1)}>
                            <ArrowLeft /> <span>{title(at - 1)}</span>
                          </button>
                        )}
                        {at < parts.length - 1 && (
                          <button type="button" onClick={() => turnTo(at + 1)}>
                            <span>{title(at + 1)}</span> <ArrowRight />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              <div className="doc-marks" ref={marks} data-beside />
            </div>
          </div>
        </div>
      )}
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

// The texts of the parts, each read once someone looks for words in it.
const read = new WeakMap<DocumentView, string[]>()
function* textsOf(view: DocumentView) {
  let texts = read.get(view)
  if (!texts) read.set(view, (texts = []))
  for (const [index, part] of view.parts.entries())
    yield (texts[index] ??= textOfPart(part, view.format === 'pptx' && !!part.name))
}
