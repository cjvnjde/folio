import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react'
import { redo, redoDepth, undo, undoDepth } from '@codemirror/commands'
import { openSearchPanel } from '@codemirror/search'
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
import { FileText, type OpenText } from '../files/FileText'
import { OpenTable } from '../files/OpenTable'
import type { TableFile } from '../files/tableFile'
import { readText } from '../files/textFile'
import { htmlPreview } from '../media/htmlPreview'
import type { FilePlace, FullView } from '../parts/fullView'
import { tooLarge } from '../parts/blockTools'
import { FullTools, ToolGroup } from '../parts/FullTools'
import { Opening } from '../parts/Opening'
import { render } from '../parts/reactWidget'
import { Tool } from '../parts/ToolButtons'
import { fullKind, type Shown } from './openFile'
import { PdfView } from './PdfView'
import { SelectionTools, usePicked } from './SelectionTools'
import { searchElsewhere, TextSearch } from './TextSearch'
import { useNote } from './useNote'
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
  const { assetURL, editAsset, onError } = useNote(page)
  const [table, setTable] = useState<TableFile>()
  const follow = table?.subscribe ?? never
  const canUndo = useSyncExternalStore(follow, () => !!table?.canUndo)
  const canRedo = useSyncExternalStore(follow, () => !!table?.canRedo)
  function open(table: TableFile) {
    setTable(table)
    page.edit = (change) => table.replace(change)
    page.close = () => table.finish()
  }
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
        </ToolGroup>
      </FullTools>
      <div className="full-file">
        <OpenTable
          entry={entry}
          assetURL={assetURL}
          editAsset={editAsset}
          onError={onError}
          onOpen={open}
          onCell={(row, column) => {
            const name = table?.table.rows[0].cells[column - 1]
            const at = row ? `row ${row}` : 'the names of the columns'
            page.look({ selected: column ? `${at}, column ${name || column}` : undefined })
          }}
        />
      </div>
    </>
  )
}

/** Selects words of a text, if they are still there. */
function showWords(view: EditorView, words = '') {
  const at = words ? view.state.doc.toString().indexOf(words) : -1
  if (at < 0) return
  const selection = EditorSelection.single(at, at + words.length)
  view.dispatch({ selection, effects: EditorView.scrollIntoView(selection.main, { y: 'center' }) })
}

function TextView({ page, entry, place }: Props & { place?: FilePlace }) {
  const { openAsset, dark, vimMode, onSave, onError, onFilePassage, comments } = useNote(page)
  const { shown, titled } = useKeys()
  const area = useRef<HTMLDivElement>(null)
  const [text, setText] = useState<OpenText>()
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  // The text while someone looks for words in it.
  const [searched, setSearched] = useState<EditorState>()
  const input = useRef<HTMLInputElement>(null)
  function find(view: EditorView) {
    openSearchPanel(view)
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
    page.find = () => void find(text.view)
    page.show = ({ words }) => showWords(text.view, words)
    page.focus = () => text.view.focus()
    page.close = (gone) => telling(text.close(gone), onError)
    page.focus()
    if (place) page.show(place)
  }
  const ask = (quote: string) => onFilePassage!({ from: 0, to: 0, quote, file: entry.id })
  const asks = comments && onFilePassage ? ask : undefined
  const read = () => {
    const { state } = text!.view
    const { from, to } = state.selection.main
    return state.sliceDoc(from, to).trim() || undefined
  }
  const picked = usePicked(page, area, read, asks)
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
  const { assetURL } = useNote(page)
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

function FileView({ page, entry: opened, place, shown }: Props & { place?: FilePlace; shown?: Shown }) {
  const { entries } = useNote(page)
  // It can get another name or content while it is open.
  const entry = entries.find(({ id }) => id === opened.id) ?? opened
  const props = { page, entry }
  switch (fullKind(opened)) {
    case 'PDF':
      return <PdfView {...props} place={place} />
    case 'table':
      return <TableView {...props} />
    case 'file':
      return <TextView {...props} place={place} />
    case 'page':
      return <HtmlView {...props} shown={shown} />
    // A canvas has a view of its own, and other files don't open.
    case 'canvas':
    case undefined:
      return null
  }
}

/** Shows a file in the view that covers its note. */
export function showFile(page: FullView, entry: Entry, place?: FilePlace, shown?: Shown) {
  render(page.element, <FileView page={page} entry={entry} place={place} shown={shown} />)
}
