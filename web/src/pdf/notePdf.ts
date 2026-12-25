import { collectSnapshotData, encodeSnapshot } from 'dompdf.js'
import type { Document } from '../api'
import { splitTitle, label } from '../vault/titles'
import { drawNote, loaded, type Source } from './draw'
import { loadFonts, mathFaces, showFonts, textFaces } from './fonts'
import { charsOf, finish } from './letters'
import type { Answer } from './pdfMaker.worker'
import { paginate } from './pages'
import { continueLines, fit, pictures, plain, splitLetters, splitSpaces } from './prepare'
import './paper.css'

// Makes a PDF of a note in the browser. The editor only draws what is on screen, so all of the
// note is drawn once more, out of sight and with the light colors. dompdf.js then reads where
// everything is on that page, and a worker makes the file of it.

// A4, in points. A pixel of the page is as large as in print.
const [paperWidth, paperHeight] = [595.28, 841.89]
const margin = 56
const pixel = 0.75
// The number of the page stands in the margin at the bottom.
const foot = 28
/** The height of a page without its margins, in pixels. */
const sheet = (paperHeight - 2 * margin) / pixel

/** Turns what was read from the page into the file. */
function make(pages: Uint8Array) {
  return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    const worker = new Worker(new URL('./pdfMaker.worker.ts', import.meta.url), { type: 'module' })
    const end = () => worker.terminate()
    worker.onmessage = ({ data }: MessageEvent<Answer>) => {
      end()
      if ('pdf' in data) resolve(data.pdf)
      else reject(new Error(data.error))
    }
    worker.onerror = (event) => {
      event.preventDefault()
      end()
      reject(new Error('Could not make the PDF'))
    }
    worker.postMessage(pages, [pages.buffer])
  })
}

// Calendars and charts look at their size once they are on the page. A page in the background
// never gets there, and does without.
const drawn = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 300)
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve)))
  })

/** Makes a PDF of a note as it is now. */
export async function notePdf(doc: Document, source: Source) {
  const controller = new AbortController()
  const { signal } = controller
  const host = document.createElement('div')
  host.className = 'paper-host'
  host.inert = true
  host.ariaHidden = 'true'
  const live = document.createElement('article')
  live.className = 'paper fr-widget'
  host.append(live)
  document.body.append(host)
  try {
    const fonts = await loadFonts(textFaces)
    await showFonts(fonts, signal)
    await drawNote(live, doc, source, signal)
    await drawn()
    await Promise.allSettled([...live.querySelectorAll('img')].map(loaded))
    // What draws itself again, such as a view, never sees the changes to the copy.
    const page = live.cloneNode(true) as HTMLElement
    live.after(page)
    plain(page, source.entries)
    await document.fonts.ready
    fit(page)
    await pictures(page, signal)
    const chars = new Map(
      fonts
        .filter(({ weight, italic }) => weight === 400 && !italic)
        .map((font) => [font.family, charsOf(font.bytes)]),
    )
    const fontOf = (family: string) => chars.get(family)
    splitLetters(page, fontOf)
    continueLines(page)
    paginate(page, sheet)
    splitSpaces(page)
    fonts.push(...(await loadFonts(mathFaces(page))))
    const several = page.offsetHeight > sheet + 1
    const { title } = splitTitle(label({ ...doc, kind: 'note' }))
    const data = await collectSnapshotData(page, {
      format: 'a4',
      pageWidthPt: paperWidth,
      pageHeightPt: paperHeight,
      pagination: true,
      marginPt: [margin, margin, several ? margin - foot : margin, margin],
      backgroundColor: '#ffffff',
      fontConfig: fonts.map(({ family, weight, italic, bytes }) => ({
        fontFamily: family,
        fontWeight: weight,
        fontStyle: italic ? 'italic' : 'normal',
        fontBytes: bytes,
      })),
      jpegQuality: 0.9,
      compress: true,
      objectStreams: true,
      putOnlyUsedFonts: true,
      tagged: true,
      // Nobody knows the language of a note.
      lang: '',
      metadata: { title, creator: 'Folio', producer: 'Folio' },
      respectCssPage: false,
      pageConfig: several
        ? {
            footer: {
              height: foot / pixel,
              content: '${currentPage} / ${totalPages}',
              contentColor: '#696967',
              contentFontSize: 11.5,
              contentPosition: 'center',
              slots: [],
            },
          }
        : {},
    })
    await finish(data, fontOf)
    signal.throwIfAborted()
    const pdf = await make(encodeSnapshot(data, []))
    return new Blob([pdf], { type: 'application/pdf' })
  } finally {
    controller.abort()
    host.remove()
  }
}
