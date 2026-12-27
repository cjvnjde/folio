import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { redo, undo } from '@codemirror/commands'
import { openSearchPanel } from '@codemirror/search'
import { EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { MessageCircle, Redo2, Search, Undo2 } from 'lucide-react'
import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { htmlLimit } from '../../markdown/htmlLimit'
import { keys } from '../../ui/shortcuts'
import { basename } from '../../vault/paths'
import { FileText, type OpenText } from '../files/FileText'
import { OpenTable } from '../files/OpenTable'
import type { TableFile } from '../files/tableFile'
import { readText } from '../files/textFile'
import { htmlPreview } from '../media/htmlPreview'
import { FullView, type FilePlace } from '../parts/fullView'
import { FullTools, ToolGroup } from '../parts/FullTools'
import { render, unmount } from '../parts/reactWidget'
import { Tool } from '../parts/ToolButtons'
import { FileName } from './FileName'
import { fullKind, type Shown } from './openFile'
import { PdfView } from './PdfView'
import { SelectionTools, usePicked } from './SelectionTools'
import { useNote } from './useNote'
import './full.css'

interface Props {
  page: FullView
  entry: Entry
}

const History = ({ back, forward }: { back: () => void; forward: () => void }) => (
  <>
    <Tool name={`Undo (${keys('Mod-z')})`} icon={<Undo2 />} act={back} />
    <Tool name={`Redo (${keys('Mod-Shift-z')})`} icon={<Redo2 />} act={forward} />
  </>
)

function TableView({ page, entry }: Props) {
  const { assetURL, editAsset, onError } = useNote(page)
  const [table, setTable] = useState<TableFile>()
  function open(table: TableFile) {
    setTable(table)
    page.edit = (change) => table.replace(change)
    page.close = () => table.finish()
  }
  return (
    <>
      <FullTools label="Table tools" leave={() => void page.leave()}>
        <FileName entry={entry} />
        <ToolGroup>
          <History back={() => table?.undo()} forward={() => table?.redo()} />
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
  const area = useRef<HTMLDivElement>(null)
  const [text, setText] = useState<OpenText>()
  function open(text: OpenText) {
    setText(text)
    page.edit = async (change) => text.change(change)
    page.find = () => void openSearchPanel(text.view)
    page.show = ({ words }) => showWords(text.view, words)
    page.focus = () => text.view.focus()
    page.close = async (gone) => {
      try {
        await text.close(gone)
      } catch (error) {
        onError(errorMessage(error))
        throw error
      }
    }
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
      <FullTools label="Text tools" leave={() => void page.leave()}>
        <FileName entry={entry} />
        <ToolGroup>
          <History back={() => text && undo(text.view)} forward={() => text && redo(text.view)} />
          <Tool
            name={`Find (${keys('Mod-f')})`}
            icon={<Search />}
            act={() => text && openSearchPanel(text.view)}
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
        />
      </div>
      {picked && asks && (
        <SelectionTools page={page} rect={picked.rect}>
          <button type="button" title={`Add to chat (${keys('Mod-j')})`} onClick={() => ask(picked.what)}>
            <MessageCircle /> Chat
          </button>
        </SelectionTools>
      )}
    </>
  )
}

function HtmlView({ page, entry, shown }: Props & { shown?: Shown }) {
  const { id, hash, size, path } = entry
  const { assetURL } = useNote(page)
  const host = useRef<HTMLDivElement>(null)
  const [problem, setProblem] = useState('')
  const connect = useEffectEvent(() => shown?.connectData?.())
  useEffect(() => {
    const ended = new AbortController()
    async function open() {
      if (size > htmlLimit) throw new Error('This page is too large to show.')
      const frame = htmlPreview(await readText(id, assetURL, ended.signal), () => connect())
      frame.title = basename(path)
      host.current!.replaceChildren(frame)
    }
    open().then(
      () => setProblem(''),
      (error: unknown) => ended.signal.aborted || setProblem(errorMessage(error)),
    )
    return () => ended.abort()
  }, [id, hash, size, path, assetURL])
  return (
    <>
      <FullTools label="Page tools" leave={() => void page.leave()}>
        <FileName entry={entry} />
      </FullTools>
      <div className="full-file full-html" ref={host} />
      {problem && <p className="full-problem">{problem}</p>}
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

/** Shows a file over the page of the note. */
export function showFile(note: EditorView, entry: Entry, place?: FilePlace, shown?: Shown) {
  const page = new FullView(note, entry.id, basename(entry.path))
  const { element } = page
  element.classList.add(fullKind(entry) === 'PDF' ? 'is-paper' : 'is-file')
  page.signal.addEventListener('abort', () => unmount(element))
  render(element, <FileView page={page} entry={entry} place={place} shown={shown} />)
  page.focus()
}
