import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { MessageCircle, Redo2, Search, Undo2 } from 'lucide-react'
import type { Entry } from '../../api'
import { errorMessage, telling } from '../../lib/errors'
import { loadPart } from '../../lib/lazyPart'
import { readState, keepState } from '../../sync/appState'
import { useKeys } from '../../ui/commands'
import { forInputMethod } from '../../ui/inputMethod'
import { keys } from '../../ui/shortcuts'
import { fileDrop } from '../../ui/fileDrop'
import { sheetPath } from '../../vault/fileTypes'
import { wikiTarget } from '../../vault/links'
import { basename } from '../../vault/paths'
import { readText } from '../files/textFile'
import { useFileProps, type FullView } from '../parts/fullView'
import { FileSearch, FullTools, ToolGroup } from '../parts/FullTools'
import { Opening } from '../parts/Opening'
import { Tool } from '../parts/ToolButtons'
import type { Book } from './book'
import { linkedFile, sheetsBeside, tabInFormula } from './places'
import type { Grid, SheetGrid } from './SheetGrid'
import { SheetLinkBox, wikiLink } from './SheetLinkBox'
import './sheet.css'

interface Open {
  book: Book
  SheetGrid: typeof SheetGrid
}

const keyOf = (id: string) => `sheet:${id}`
const loadGrid = () => loadPart(import('./SheetGrid'))
const loadOthers = () => loadPart(import('./otherSheets'))
/** So long after the last change, formulas are looked through for other files. */
const pause = 250

/** A sheet at full size. It works as in Google Sheets, with its history and search in the header. */
export function SheetView({ page, entry }: { page: FullView; entry: Entry }) {
  const { openAsset, assetURL, entries, dark, onError, onLink, onUpload, onFilePassage, comments } =
    useFileProps(page)
  const { shown: keysOf } = useKeys()
  const { id, path } = entry
  const grid = useRef<Grid>(null)
  const [open, setOpen] = useState<Open>()
  const [missing, setMissing] = useState<{ problem?: string } | undefined>({})
  const [steps, setSteps] = useState({ canUndo: false, canRedo: false, turn: 0 })
  const report = useEffectEvent((error: unknown) => onError(errorMessage(error)))

  const look = useEffectEvent((book: Book) => {
    const { place } = book
    page.look({ selected: place })
    keepState(keyOf(id), place)
  })
  const follow = useEffectEvent((target: string) => {
    const file = linkedFile(target)
    onLink(file ?? target, file !== undefined, path)
  })
  const [asked, setAsked] = useState<{ link?: string }>()
  // The component is still rendering the dialog that this one stands in for.
  const askLink = (book: Book, row: number, column: number) =>
    setTimeout(() => {
      grid.current?.closeDialog()
      book.select(row, column)
      setAsked({ link: book.linked })
    })
  function setLink(book: Book, target?: string, label?: string) {
    book.link(target, label)
    endLink()
  }
  function endLink() {
    setAsked(undefined)
    grid.current?.refresh()
    grid.current?.focus()
  }

  // Files from outside go to the attachments, and the cell links to them.
  async function addFiles(book: Book, files: File[]) {
    try {
      for (const [at, file] of files.entries()) {
        const added = await onUpload(file)
        if (at) book.goBelow()
        book.link(wikiLink(wikiTarget(added, path, entries)), basename(added.path))
      }
      grid.current?.refresh()
    } catch (error) {
      onError(errorMessage(error))
    }
  }
  const area = useRef<HTMLDivElement>(null)
  function receive(files: File[], event?: DragEvent) {
    const book = open?.book
    if (!book) return
    if (event) grid.current?.selectAt(event.clientX, event.clientY)
    void addFiles(book, files)
  }
  const dropped = useEffectEvent(receive)

  const step = ({ canUndo, canRedo }: Book) => setSteps(({ turn }) => ({ canUndo, canRedo, turn: turn + 1 }))

  useEffect(() => {
    let book: Book | undefined
    let left = false
    async function start() {
      const { Book, SheetGrid, startGrid } = await loadGrid()
      await startGrid()
      if (left) return
      const file = await openAsset(id, {
        read: () => book!.text(),
        show(text) {
          try {
            book!.show(text)
          } catch (error) {
            report(error)
          }
        },
      })
      if (left) return file
      try {
        book = new Book(file.text, {
          changed() {
            file.changed()
            step(book!)
          },
          looked: () => look(book!),
          refresh() {
            grid.current?.refresh()
            step(book!)
          },
          isEditing: () => !!grid.current?.isEditing(),
          follow: (target) => follow(target),
          askLink: (row, column) => askLink(book!, row, column),
        })
      } catch (error) {
        await file.close().catch(() => {})
        throw error
      }
      const opened = book
      const last = readState(keyOf(id))
      if (typeof last === 'string') opened.goTo(last)
      setOpen({ book, SheetGrid })
      setMissing(undefined)
      page.edit = async (change) => {
        grid.current?.finish()
        opened.edit(change)
      }
      page.close = (gone) => {
        grid.current?.finish()
        return telling(file.close(gone), (message) => report(message))
      }
      page.shows(({ place }) => {
        if (place) opened.goTo(place)
      })
      return file
    }
    const opened = start()
    opened.catch((error: unknown) => left || setMissing({ problem: errorMessage(error) }))
    return () => {
      left = true
      setOpen(undefined)
      setMissing({})
      opened
        .then((file) => file?.close())
        .then(() => book?.free())
        .catch((error: unknown) => book && report(error))
    }
  }, [page, id, openAsset])

  const book = open?.book
  useEffect(() => {
    if (!book) return
    page.focus = () => grid.current?.focus()
    look(book)
  }, [page, book])

  // Cells of other files, each time that one of them or a formula changes.
  const sheets = useMemo(() => entries.filter(({ path }) => sheetPath.test(path)), [entries])
  const versions = sheets.map(({ id, path, hash, deleted }) => `${id} ${path} ${hash} ${deleted}`).join('\n')
  const taken = useRef('')
  const { turn } = steps
  const takeOthers = useEffectEvent(async (book: Book, signal: AbortSignal) => {
    const names = book.files()
    if (!names.size && !taken.current) return
    const { importsOf } = await loadOthers()
    const files = await importsOf(
      names,
      sheetsBeside(path, sheets),
      sheets,
      (entry) => readText(entry.id, assetURL, signal),
      [id],
    )
    const text = JSON.stringify([...files])
    if (signal.aborted || text === taken.current) return
    taken.current = names.size ? text : ''
    book.setImported(files)
  })
  useEffect(() => {
    if (!book) return
    const ended = new AbortController()
    const timer = setTimeout(
      () => takeOthers(book, ended.signal).catch((error: unknown) => ended.signal.aborted || report(error)),
      pause,
    )
    return () => {
      clearTimeout(timer)
      ended.abort()
    }
  }, [book, turn, versions])

  const asks = !!(comments && onFilePassage)
  function ask() {
    if (!book || !asks) return false
    const { place, selected } = book
    onFilePassage({ from: 0, to: 0, quote: selected || place, file: id, place })
    return true
  }
  const quote = useEffectEvent(ask)
  const find = useEffectEvent((query = '') => openSearch(query))
  useEffect(() => {
    page.quote = () => quote()
    page.find = (query) => find(query)
  }, [page])

  // The search takes the place of the tools.
  const input = useRef<HTMLInputElement>(null)
  const [search, setSearch] = useState<{ query: string; at: number }>()
  const matches = useMemo(
    () => (book && search?.query ? book.find(search.query) : []),
    // A change can bring new ones.
    // oxlint-disable-next-line react/exhaustive-deps
    [book, search?.query, turn],
  )
  function openSearch(query = search?.query ?? '') {
    setSearch({ query, at: 0 })
    input.current?.select()
  }
  function goToMatch(at: number, query = search!.query) {
    const found = query === search?.query ? matches : (book?.find(query) ?? [])
    const next = found.length ? (at + found.length) % found.length : 0
    setSearch({ query, at: next })
    if (found.length) book!.goTo(found[next])
  }
  function endSearch() {
    setSearch(undefined)
    grid.current?.focus()
  }

  useEffect(() => fileDrop(area.current!, { receive: (files, event) => dropped(files, event) }), [])
  return (
    <>
      <FullTools
        label="Sheet tools"
        page={page}
        search={
          search && (
            <FileSearch
              label="Find in sheet"
              input={input}
              query={search.query}
              change={(query) => goToMatch(0, query)}
              press={(event) => {
                if (forInputMethod(event)) return
                if (event.key === 'Escape') endSearch()
                else if (event.key === 'Enter' && event.target instanceof HTMLInputElement)
                  goToMatch(search.at + (event.shiftKey ? -1 : 1))
                else return
                event.preventDefault()
                event.stopPropagation()
              }}
              current={matches.length ? search.at + 1 : 0}
              total={matches.length}
              previous={() => goToMatch(search.at - 1)}
              next={() => goToMatch(search.at + 1)}
              close={endSearch}
            />
          )
        }
      >
        <ToolGroup>
          <Tool
            name="Undo"
            keys={keys('Mod-z')}
            icon={<Undo2 />}
            disabled={!steps.canUndo}
            act={() => {
              book?.undo()
              grid.current?.refresh()
            }}
          />
          <Tool
            name="Redo"
            keys={keys('Mod-Shift-z')}
            icon={<Redo2 />}
            disabled={!steps.canRedo}
            act={() => {
              book?.redo()
              grid.current?.refresh()
            }}
          />
          {asks && (
            <Tool
              name="Add to chat"
              keys={keysOf('chat')}
              icon={<MessageCircle />}
              disabled={!book}
              act={ask}
            />
          )}
          <Tool name="Find in sheet" keys={keysOf('find')} icon={<Search />} act={() => openSearch()} />
        </ToolGroup>
      </FullTools>
      <div
        className="full-file full-sheet"
        ref={area}
        onPasteCapture={(event) => {
          const { files, types } = event.clipboardData
          if (!files.length || types.includes('text/plain') || grid.current?.isEditing()) return
          event.preventDefault()
          event.stopPropagation()
          receive(Array.from(files))
        }}
      >
        {open && (
          <open.SheetGrid
            ref={grid}
            book={open.book}
            dark={dark}
            name={basename(path)}
            onReady={() => page.takeFocus()}
            onEscape={() => void page.leave?.()}
          />
        )}
        {open && asked && (
          <SheetLinkBox
            entry={entry}
            entries={entries}
            link={asked.link}
            tab={tabInFormula(open.book.tab)}
            anchor={() => grid.current?.cell() ?? null}
            save={(target, label) => setLink(open.book, target, label)}
            close={endLink}
          />
        )}
      </div>
      {missing && <Opening {...missing} />}
    </>
  )
}
