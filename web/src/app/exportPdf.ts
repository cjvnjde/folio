import type { Document } from '../api'
import { errorMessage } from '../lib/errors'
import { LoadError } from '../lib/lazyPart'
import { saveFile } from '../lib/saveFile'
import type { Vault } from '../sync/types'
import { notify, notifyWhile, offer } from '../ui/Toasts'
import { noteName } from '../vault/paths'
import { splitTitle } from '../vault/titles'

// A phone has no folder for downloads that people look into, so the file goes to another app.
async function share(file: File) {
  try {
    await navigator.share({ files: [file] })
  } catch (error) {
    const { name } = error as Error
    // They closed the sheet.
    if (name === 'AbortError') return
    // A page can only open it soon after a tap. A long note takes longer than that.
    if (name === 'NotAllowedError') offer('The PDF is ready.', 'Share', () => void share(file))
    else saveFile(file.name, file)
  }
}

async function make(doc: Document, vault: Vault) {
  const { notePdf } = await import('../pdf/notePdf').catch((error: unknown) => {
    throw new LoadError(error)
  })
  const name = noteName(doc.path)
  return new File([await notePdf(doc, vault)], `${splitTitle(name).title || name}.pdf`, {
    type: 'application/pdf',
  })
}

let busy = false

/** Makes a PDF of a note and gives it to the person, as a download or for another app. */
export async function exportPdf(doc: Document, vault: Vault, touch: boolean) {
  if (busy) return
  busy = true
  try {
    const file = await notifyWhile('Making the PDF…', make(doc, vault))
    if (touch && navigator.canShare?.({ files: [file] })) void share(file)
    else saveFile(file.name, file)
  } catch (error) {
    notify(errorMessage(error))
  } finally {
    busy = false
  }
}
