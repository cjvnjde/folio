import type { EditorView } from '@codemirror/view'
import { errorMessage } from '../../lib/errors'
import { relative } from '../../vault/paths'
import { insertionPoint, putBlock } from '../text/newBlock'
import type { EditorProps } from '../types'
import { openCanvas } from './whiteboard'

/** The file of a new canvas. Two of them are never the same, so that each stays a file of its own. */
export const emptyCanvas = (name: string) =>
  new File([JSON.stringify({ type: 'excalidraw', version: 2, elements: [], id: crypto.randomUUID() })], name)

/** Adds an empty canvas below the line with the caret and opens it over the page. */
export async function insertCanvas(
  view: EditorView,
  { doc, onUpload, openAsset, onError }: Pick<EditorProps, 'doc' | 'onUpload' | 'openAsset' | 'onError'>,
) {
  try {
    const entry = await onUpload(emptyCanvas('Canvas.excalidraw'))
    if (!view.dom.isConnected) return
    putBlock(view, insertionPoint(view.state), `![Canvas](${relative(doc.path, entry.path)})`)
    await openCanvas(view, entry.id, { openAsset, onError })
  } catch (error) {
    onError(errorMessage(error))
  }
}
