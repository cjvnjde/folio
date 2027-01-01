import { EditorView } from '@codemirror/view'
import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { loadPart } from '../../lib/lazyPart'
import {
  canvasPath,
  documentKind,
  htmlPath,
  pdfPath,
  sheetPath,
  textLook,
  type DocumentKind,
} from '../../vault/fileTypes'
import { basename } from '../../vault/paths'
import { coverOf, FullView, type FilePlace, type FileProps } from '../parts/fullView'
import { coverNote, drawOpening, openPage } from '../parts/Opening'
import { workspace } from '../text/presentation'
import { openCanvas, openCanvasPage } from '../whiteboard/whiteboard'

type FileKind = 'canvas' | 'sheet' | 'PDF' | 'table' | 'file' | 'page' | DocumentKind

/** What a file is that opens at full size, to read it or to work on it. */
export function fullKind(entry: Pick<Entry, 'kind' | 'path' | 'size'>): FileKind | undefined {
  const { kind, path } = entry
  if (kind !== 'asset') return
  if (canvasPath.test(path)) return 'canvas'
  if (sheetPath.test(path)) return 'sheet'
  if (pdfPath.test(path)) return 'PDF'
  if (htmlPath.test(path)) return 'page'
  const look = textLook(entry)
  return look === 'text' ? 'file' : (look ?? documentKind(path))
}

/** What only the note knows about a file that it shows. */
export interface Shown {
  /** Lets a web page keep data in the note. */
  connectData?: () => MessagePort | undefined
}

/** These go on behind the header. Others start below it. */
const papers: Partial<Record<FileKind, string>> = {
  PDF: 'is-paper',
  document: 'is-document',
  presentation: 'is-document',
  book: 'is-document',
}
const lookOf = (kind?: FileKind) => (kind && papers[kind]) ?? 'is-file'
const loadFiles = () => loadPart(import('./FileView'))

/** Opens a file over the note, in place of another one that is open there. */
export async function openFile(note: EditorView, entry: Entry, place?: FilePlace, shown?: Shown) {
  const props = note.state.facet(workspace)!.props()
  const cover = coverOf(note)
  if (cover?.file.id === entry.id) return place && cover.show(place)
  // It stays when it can't be saved.
  if (cover && !(await cover.leave())) return
  const kind = fullKind(entry)
  if (kind === 'canvas') {
    const opening = openCanvas(note, entry.id, props)
    const canvas = coverOf(note)
    if (place && canvas?.file.id === entry.id) canvas.show(place)
    return opening
  }
  // Another one can be there by now, or another note.
  if (coverOf(note) || !note.dom.isConnected) return
  const page = coverNote(note, entry.id, basename(entry.path), lookOf(kind))
  if (place) page.show(place)
  try {
    const { showFile } = await loadFiles()
    if (page.isShown) showFile(page, entry, shown)
  } catch (error) {
    if (await page.leave()) props.onError(errorMessage(error))
  }
}

/** Opens a file on a page of its own, until that says that it is `gone`. */
export function openFilePage(host: HTMLElement, entry: Entry, props: () => FileProps) {
  const kind = fullKind(entry)
  if (kind === 'canvas') return openCanvasPage(host, entry.id, props)
  const page = new FullView(entry.id, basename(entry.path), props)
  openPage(page, host, lookOf(kind))
  loadFiles().then(
    ({ showFile }) => page.isShown && showFile(page, entry),
    (error: unknown) => page.isShown && drawOpening(page, errorMessage(error)),
  )
  return page
}

/** Opens a file that a block of a note shows. */
export function expand(block: HTMLElement, entry: Entry, shown?: Shown, place?: FilePlace) {
  const editor = block.closest<HTMLElement>('.cm-editor')
  const note = editor && EditorView.findFromDOM(editor)
  if (note) void openFile(note, entry, place, shown)
}
