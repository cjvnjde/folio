import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { redo, redoDepth, undo, undoDepth } from '@codemirror/commands'
import { openSearchPanel, setSearchQuery } from '@codemirror/search'
import { EditorSelection, type EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { MessageCircle, Redo2, Search, Undo2 } from 'lucide-react'
import type { Entry } from '../../api'
import { errorMessage, telling } from '../../lib/errors'
import { htmlLimit } from '../../markdown/htmlLimit'
import { useContent } from '../../sync/useContent'
import { useKeys } from '../../ui/commands'
import { keys } from '../../ui/shortcuts'
import { basename } from '../../vault/paths'
import { cellAt, placeOfCell, type Cell, type MarkedCell } from '../files/cellParts'
import { FileText, type OpenText } from '../files/FileText'
import { OpenTable } from '../files/OpenTable'
import type { TableFile } from '../files/tableFile'
import { readText } from '../files/textFile'
import { htmlPreview } from '../media/htmlPreview'
import { useFileProps, type FilePlace, type FullView } from '../parts/fullView'
import { findQuery } from '../parts/FindPanel'
import { tooLarge } from '../parts/blockTools'
import { FullTools, ToolGroup } from '../parts/FullTools'
import { partMarking } from '../parts/markedParts'
import { Opening } from '../parts/Opening'
import { usePartMarks } from '../parts/partMarks'
import { render } from '../parts/reactWidget'
import { Tool } from '../parts/ToolButtons'
import { fullKind, type Shown } from './openFile'
import { DocumentPage } from './DocumentPage'
import { PdfView } from './PdfView'
import { SelectionTools, usePicked } from './SelectionTools'
import { searchElsewhere, TextSearch } from './TextSearch'

import './full.css'

interface Props {
  page: FullView
  entry: Entry
}

interface Steps {
  canUndo: boolean
  canRedo: boolean
  back: () => void
  forward: () => void
}
const History = ({ canUndo, canRedo, back, forward }: Steps) => (
  <>
    <Tool name="Undo" keys={keys('Mod-z')} icon={<Undo2 />} disabled={!canUndo} act={back} />
    <Tool name="Redo" keys={keys('Mod-Shift-z')} icon={<Redo2 />} disabled={!canRedo} act={forward} />
  </>
)

const never = () => () => {}

function TableView({ page, entry }: Props) {
  const { assetURL, editAsset, onError, onFilePassage, comments } = useFileProps(page)
  const { shown: keysOf } = useKeys()
  const [table, setTable] = useState<TableFile>()
  const follow = table?.subscribe ?? never
  const canUndo = useSyncExternalStore(follow, () => !!table?.canUndo)
  const canRedo = useSyncExternalStore(follow, () => !!table?.canRedo)
  function open(table: TableFile) {
    setTable(table)
    page.edit = (change) => table.replace(change)
    page.close = () => table.finish()
    page.shows(({ place }) => setShown(cellAt(place, table.table.rows[0].cells)))
  }
  const { id } = entry
  const { parts } = usePartMarks()
  const [shown, setShown] = useState<Cell>()
  const [cell, setCell] = useState<Cell>()
  const rows = useSyncExternalStore(follow, () => table?.table.rows)
  const names = rows?.[0].cells
  const marked = useMemo(
    () =>
      parts.flatMap((part): MarkedCell[] => {
        const cell = names && part.file === id ? cellAt(part.place, names) : undefined
        return cell ? [{ ...cell, part }] : []
      }),
    [parts, id, names],
  )
  const words = cell && rows?.[cell.row]?.cells[cell.column - 1]?.trim()
  function ask() {
    if (!words || !onFilePassage) return false
    onFilePassage({ from: 0, to: 0, quote: words, file: id, place: placeOfCell(cell, names!) })
    return true
  }
  const quote = useEffectEvent(() => comments && ask())
  useEffect(() => {
    page.quote = () => quote()
  }, [page])
  return (
    <>
      <FullTools label="Table tools" page={page}>
        <ToolGroup>
          <History
            canUndo={canUndo}
            canRedo={canRedo}
            back={() => table?.undo()}
            forward={() => table?.redo()}
          />
          {comments && onFilePassage && (
            <Tool
              name="Add to chat"
              keys={keysOf('chat')}
              icon={<MessageCircle />}
              disabled={!words}
              act={ask}
            />
          )}
        </ToolGroup>
      </FullTools>
      <div className="full-file">
        <OpenTable
          entry={entry}
          assetURL={assetURL}
          editAsset={editAsset}
          onError={onError}
          onOpen={open}
          marked={marked}
          shown={shown}
          onCell={(row, column) => {
            const cell = column ? { row, column } : undefined
            setCell(cell)
            page.look({ selected: cell && placeOfCell(cell, table?.table.rows[0].cells ?? []) })
          }}
        />
      </div>
    </>
  )
}

/** Where words of a text are now. The same words can be on several lines. */
function findIn({ doc }: EditorState, words?: string, place?: string) {
  if (!words) return
  const line = Number(place?.match(/^line (\d+)$/)?.[1])
  const text = doc.toString()
  const start = line >= 1 && line <= doc.lines ? doc.line(line).from : 0
  const next = text.indexOf(words, start)
  const at = next < 0 || (start && doc.lineAt(next).number !== line) ? text.indexOf(words) : next
  return at < 0 ? undefined : { from: at, to: at + words.length }
}

/** Selects words of a text, or jumps to a 1-based line, if present. */
function showWords(view: EditorView, { words, place }: FilePlace) {
  const at = findIn(view.state, words, place)
  if (at) {
    const selection = EditorSelection.single(at.from, at.to)
    view.dispatch({ selection, effects: EditorView.scrollIntoView(selection.main, { y: 'center' }) })
    return
  }
  const line = Number(place?.match(/^line (\d+)$/)?.[1])
  if (line >= 1 && line <= view.state.doc.lines) {
    const anchor = view.state.doc.line(line).from
    view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) })
  }
}

function TextView({ page, entry }: Props) {
  const { openAsset, dark, vimMode, onSave, onError, onFilePassage, comments } = useFileProps(page)
  const { shown, titled } = useKeys()
  const area = useRef<HTMLDivElement>(null)
  const [text, setText] = useState<OpenText>()
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  // The text while someone looks for words in it.
  const [searched, setSearched] = useState<EditorState>()
  const input = useRef<HTMLInputElement>(null)
  function find(view: EditorView, query?: string) {
    openSearchPanel(view)
    if (query !== undefined) {
      const next = findQuery(query)
      const effects = [setSearchQuery.of(next)]
      const match = next.valid && next.getCursor(view.state).next()
      if (match && !match.done) {
        const selection = EditorSelection.single(match.value.from, match.value.to)
        view.dispatch({
          effects: [...effects, EditorView.scrollIntoView(selection.main, { y: 'center' })],
          selection,
          userEvent: 'select.search',
        })
      } else view.dispatch({ effects })
    }
    // It is there already when the search is open.
    input.current?.select()
    return true
  }
  function changed({ state }: EditorView) {
    setCanUndo(undoDepth(state) > 0)
    setCanRedo(redoDepth(state) > 0)
  }
  function open(text: OpenText) {
    setText(text)
    changed(text.view)
    page.edit = async (change) => text.change(change)
    page.find = (query) => void find(text.view, query)
    page.focus = () => text.view.focus()
    page.close = (gone) => telling(text.close(gone), onError)
    if (page.takesFocus) page.focus()
    page.shows((place) => {
      showWords(text.view, place)
      if (place.find !== undefined) find(text.view, place.find)
    })
  }
  function ask(picked: { quote: string; place: string }) {
    const { state } = text!.view
    // It is marked now.
    text!.view.dispatch({ selection: { anchor: state.selection.main.to } })
    onFilePassage!({ from: 0, to: 0, ...picked, file: entry.id })
  }
  const asks = comments && onFilePassage ? ask : undefined
  const read = () => {
    const { state } = text!.view
    const { from, to } = state.selection.main
    const words = state.sliceDoc(from, to)
    const quote = words.trim()
    const start = from + words.length - words.trimStart().length
    return quote ? { quote, place: `line ${state.doc.lineAt(start).number}` } : undefined
  }
  const picked = usePicked(page, area, read, asks)
  const { id } = entry
  const [marks] = useState(() =>
    partMarking({
      has: ({ file, quote }) => file === id && !!quote,
      find: (state, { quote, place }) => findIn(state, quote, place),
    }),
  )
  return (
    <>
      <FullTools
        label="Text tools"
        page={page}
        search={text && searched && <TextSearch view={text.view} state={searched} input={input} />}
      >
        <ToolGroup>
          <History
            canUndo={canUndo}
            canRedo={canRedo}
            back={() => text && undo(text.view)}
            forward={() => text && redo(text.view)}
          />
          <Tool
            name="Find in file"
            keys={shown('find')}
            icon={<Search />}
            act={() => text && find(text.view)}
          />
        </ToolGroup>
      </FullTools>
      <div className="full-file" ref={area}>
        <FileText
          entry={entry}
          openAsset={openAsset}
          dark={dark}
          vimMode={vimMode}
          onSave={onSave}
          onError={onError}
          onOpen={open}
          onChange={changed}
          marks={marks}
          finder={{ open: find, panel: searchElsewhere(setSearched) }}
        />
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

function HtmlView({ page, entry, shown }: Props & { shown?: Shown }) {
  const { assetURL } = useFileProps(page)
  const content = useContent(entry)
  const name = basename(entry.path)
  const host = useRef<HTMLDivElement>(null)
  const [missing, setMissing] = useState<{ problem?: string } | undefined>({})
  const connect = useEffectEvent(() => shown?.connectData?.())
  const show = useEffectEvent((frame: HTMLIFrameElement) => {
    frame.title = name
    host.current!.replaceChildren(frame)
  })
  useEffect(() => {
    const ended = new AbortController()
    async function open() {
      if (content.size > htmlLimit) throw tooLarge('page')
      show(htmlPreview(await readText(content.id, assetURL, ended.signal), () => connect()))
    }
    open().then(
      () => setMissing(undefined),
      (error: unknown) => ended.signal.aborted || setMissing({ problem: errorMessage(error) }),
    )
    return () => ended.abort()
  }, [content, assetURL])
  useEffect(() => {
    const frame = host.current!.querySelector('iframe')
    if (frame) frame.title = name
  }, [name])
  return (
    <>
      <FullTools label="Page tools" page={page} />
      <div className="full-file full-html" ref={host} />
      {missing && <Opening {...missing} />}
    </>
  )
}

function FileView({ page, entry: opened, shown }: Props & { shown?: Shown }) {
  const { entries } = useFileProps(page)
  // It can get another name or content while it is open.
  const entry = entries.find(({ id }) => id === opened.id) ?? opened
  const props = { page, entry }
  switch (fullKind(opened)) {
    case 'PDF':
      return <PdfView {...props} />
    case 'table':
      return <TableView {...props} />
    case 'file':
      return <TextView {...props} />
    case 'page':
      return <HtmlView {...props} shown={shown} />
    case 'document':
    case 'spreadsheet':
    case 'presentation':
    case 'book':
      return <DocumentPage {...props} />
    // A canvas has a view of its own, and other files don't open.
    case 'canvas':
    case undefined:
      return null
  }
}

/** Shows a file at full size, over a note or on its own page. */
export function showFile(page: FullView, entry: Entry, shown?: Shown) {
  render(page.element, <FileView page={page} entry={entry} shown={shown} />)
}
