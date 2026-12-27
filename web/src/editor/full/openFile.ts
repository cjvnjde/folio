import { EditorView } from '@codemirror/view'
import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { loadPart } from '../../lib/lazyPart'
import { canvasPath, htmlPath, pdfPath, textLook } from '../../vault/fileTypes'
import { basename } from '../../vault/paths'
import { coverOf, type FilePlace } from '../parts/fullView'
import { coverNote } from '../parts/Opening'
import { workspace } from '../text/presentation'
import { openCanvas } from '../whiteboard/whiteboard'

type FileKind = 'canvas' | 'PDF' | 'table' | 'file' | 'page'

/** What a file is that can cover the page of a note, to read it or to work on it. */
export function fullKind(entry: Pick<Entry, 'kind' | 'path' | 'size'>): FileKind | undefined {
  const { kind, path } = entry
  if (kind !== 'asset') return
  if (canvasPath.test(path)) return 'canvas'
  if (pdfPath.test(path)) return 'PDF'
  if (htmlPath.test(path)) return 'page'
  const look = textLook(entry)
  return look === 'text' ? 'file' : look
}

/** What only the note knows about a file that it shows. */
export interface Shown {
  /** Lets a web page keep data in the note. */
  connectData?: () => MessagePort | undefined
}

/** Opens a file over the note, in place of another one that is open there. */
export async function openFile(note: EditorView, entry: Entry, place?: FilePlace, shown?: Shown) {
  const props = note.state.facet(workspace)!.props()
  const cover = coverOf(note)
  if (cover?.file.id === entry.id) {
    if (place) cover.show?.(place)
    return
  }
  // It stays when it can't be saved.
  if (cover && !(await cover.leave())) return
  const kind = fullKind(entry)
  if (kind === 'canvas') {
    await openCanvas(note, entry.id, props)
    const canvas = coverOf(note)
    if (place && canvas?.file.id === entry.id) canvas.show?.(place)
    return
  }
  // Another one can be there by now, or another note.
  if (coverOf(note) || !note.dom.isConnected) return
  const page = coverNote(note, entry.id, basename(entry.path), kind === 'PDF' ? 'is-paper' : 'is-file')
  try {
    const { showFile } = await loadPart(import('./FileView'))
    if (coverOf(note) === page) showFile(page, entry, place, shown)
  } catch (error) {
    if (await page.leave()) props.onError(errorMessage(error))
  }
}

/** Opens a file that a block of a note shows. */
export function expand(block: HTMLElement, entry: Entry, shown?: Shown) {
  const editor = block.closest<HTMLElement>('.cm-editor')
  const note = editor && EditorView.findFromDOM(editor)
  if (note) void openFile(note, entry, undefined, shown)
}
