import type { EditorView } from '@codemirror/view'
import { errorMessage } from '../../lib/errors'
import { relative } from '../../vault/paths'
import { openFile } from '../full/openFile'
import { addBlock } from '../text/newBlock'
import type { EditorProps } from '../types'
import { emptySheet, localeFor, printSheet } from './sheetFile'

/** The file of a new sheet, with numbers and dates as the owner writes them. */
function emptyFile() {
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions()
  return new File([printSheet(emptySheet(localeFor(navigator.language), timeZone))], 'Sheet.sheet')
}

/** Adds an empty sheet below the line with the caret and opens it over the page. */
export async function insertSheet(
  view: EditorView,
  { doc, onUpload, onError }: Pick<EditorProps, 'doc' | 'onUpload' | 'onError'>,
) {
  try {
    const entry = await onUpload(emptyFile())
    if (!view.dom.isConnected) return
    addBlock(view, `![Sheet](${relative(doc.path, entry.path)})`)
    await openFile(view, entry)
  } catch (error) {
    onError(errorMessage(error))
  }
}
