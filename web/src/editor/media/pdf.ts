import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import pdfRenderer from 'pdfjs-dist/build/pdf.renderer.min.mjs?url'
import type { Frame } from '../../api'
import { loadPart } from '../../lib/lazyPart'
import { iconButton, showError } from '../parts/blockTools'
import './pdf.css'

/**
 * Loads PDF.js and its local workers, which only a PDF needs. The viewer finds the runtime on the
 * page, so that has to be there first.
 */
export async function load() {
  const runtime = await loadPart(import('pdfjs-dist'))
  const viewer = await loadPart(import('pdfjs-dist/web/pdf_viewer.mjs'))
  runtime.GlobalWorkerOptions.workerSrc = pdfWorker
  runtime.GlobalWorkerOptions.rendererSrc = pdfRenderer
  return { ...runtime, ...viewer }
}

export const source = (url: string) => ({
  url,
  enableXfa: false,
  verbosity: 0,
  useWasm: false,
  useWorkerFetch: false,
  maxImageSize: 16_000_000,
  canvasMaxAreaInBytes: 32_000_000,
})

/** Draws the first page of a PDF in this width, with some dots for each pixel. */
export async function firstPage(url: string, width: number, sharpness: number, signal: AbortSignal) {
  const { getDocument, AnnotationMode } = await load()
  signal.throwIfAborted()
  const task = getDocument(source(url))
  try {
    const doc = await task.promise
    const page = await doc.getPage(1)
    const scale = (sharpness * width) / page.getViewport({ scale: 1 }).width
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = viewport.width
    canvas.height = viewport.height
    // For the screen it would wait for that, which stands still in the background.
    const intent = 'print'
    await page.render({ canvas, viewport, intent, annotationMode: AnnotationMode.DISABLE }).promise
    signal.throwIfAborted()
    return { canvas, pages: doc.numPages }
  } finally {
    void task.destroy()
  }
}

/** Draws an area of a page of a PDF, in percent of the page, in this width. */
export async function drawArea(url: string, number: number, area: Frame, width: number) {
  const { getDocument, AnnotationMode } = await load()
  const task = getDocument(source(url))
  try {
    const page = await (await task.promise).getPage(number)
    const whole = page.getViewport({ scale: 1 })
    const scale = Math.min(6, (100 * width) / (area.width * whole.width))
    const across = (whole.width * scale) / 100
    const down = (whole.height * scale) / 100
    const viewport = page.getViewport({ scale, offsetX: -area.x * across, offsetY: -area.y * down })
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(area.width * across))
    canvas.height = Math.max(1, Math.round(area.height * down))
    await page.render({ canvas, viewport, intent: 'print', annotationMode: AnnotationMode.DISABLE }).promise
    return canvas
  } finally {
    void task.destroy()
  }
}

// The page that an address names, as browsers know it too: #page=4.
const pageInAddress = () => Number(/^#page=(\d+)$/.exec(decodeURIComponent(location.hash))?.[1])

/** Turns the PDF that is open to the page in the address. */
export const showPageInAddress = () => window.dispatchEvent(new Event('hashchange'))

/**
 * Shows the pages of a PDF below each other, to scroll through. Only those in view are drawn.
 * If there are several, `showPager` gets what turns them. A PDF that is `open`, and not a part
 * of a note, shows the page in the address.
 */
export async function pdf(
  host: HTMLElement,
  url: string,
  name: string,
  signal: AbortSignal,
  showPager: (pager: HTMLElement[]) => void,
  open: boolean,
) {
  const { getDocument, AnnotationMode, EventBus, PDFViewer } = await load()
  signal.throwIfAborted()
  const task = getDocument(source(url))
  const ended = new AbortController()
  const stop = () => {
    signal.removeEventListener('abort', stop)
    ended.abort()
    void task.destroy()
  }
  signal.addEventListener('abort', stop, { once: true })
  const timeout = window.setTimeout(() => {
    stop()
    showError(host, 'PDF took too long to load')
  }, 15_000)
  const doc = await task.promise.finally(() => clearTimeout(timeout))
  signal.throwIfAborted()
  const first = (await doc.getPage(1)).getViewport({ scale: 1 })
  signal.throwIfAborted()

  const container = document.createElement('div')
  container.className = 'fr-pages'
  container.tabIndex = 0
  container.role = 'group'
  container.setAttribute('aria-label', `${name}, ${doc.numPages} ${doc.numPages === 1 ? 'page' : 'pages'}`)
  container.append(document.createElement('div'))
  // The room for the first page is there before it is drawn.
  host.classList.add('fr-pdf')
  host.classList.toggle('fr-one-page', doc.numPages === 1)
  host.style.setProperty('--page-shape', `${first.width} / ${first.height}`)
  host.replaceChildren(container)

  const eventBus = new EventBus()
  const viewer = new PDFViewer({
    container,
    eventBus,
    // As a picture of the page: no text to select, no links and no forms.
    textLayerMode: 0,
    annotationMode: AnnotationMode.DISABLE,
    annotationEditorMode: -1,
    removePageBorders: true,
    supportsPinchToZoom: false,
    abortSignal: ended.signal,
  } as ConstructorParameters<typeof PDFViewer>[0])
  ended.signal.addEventListener('abort', () => viewer.setDocument(null), { once: true })
  // After each change of its size the viewer scrolls to its page. If all pages show, there is
  // nothing to scroll in here, and it would move the note around it.
  viewer.scrollPageIntoView = (place) => {
    if (container.scrollHeight > container.clientHeight)
      PDFViewer.prototype.scrollPageIntoView.call(viewer, place)
  }

  // The widest page is as wide as the block.
  function fit() {
    if (ended.signal.aborted || !container.clientWidth || !viewer.pagesCount) return
    let widest = 0
    for (let index = 0; index < viewer.pagesCount; index++) {
      const { width, scale } = viewer.getPageView(index)
      widest = Math.max(widest, width / scale)
    }
    viewer.currentScale = container.clientWidth / widest
  }
  const resized = new ResizeObserver(fit)
  ended.signal.addEventListener('abort', () => resized.disconnect(), { once: true })
  eventBus.on('pagesinit', () => resized.observe(container))
  // Until all pages are known, they count as wide as the first one.
  eventBus.on('pagesloaded', () => {
    fit()
    if (!open) return
    const show = () => {
      const page = pageInAddress()
      if (page >= 1 && page <= doc.numPages) viewer.currentPageNumber = page
    }
    show()
    addEventListener('hashchange', show, { signal: ended.signal })
  })
  eventBus.on('pagerendered', ({ error }: { error?: unknown }) => {
    if (!error || ended.signal.aborted) return
    stop()
    showError(host, 'Cannot render this PDF page')
  })

  if (doc.numPages > 1) {
    const page = document.createElement('span')
    page.className = 'fr-page'
    page.setAttribute('aria-live', 'polite')
    const turn = (by: number) => () => {
      viewer.currentPageNumber += by
    }
    const prev = iconButton('Previous page', 'chevronLeft', turn(-1))
    const next = iconButton('Next page', 'chevronRight', turn(1))
    const show = (current: number) => {
      page.textContent = `${current} / ${doc.numPages}`
      prev.disabled = current === 1
      next.disabled = current === doc.numPages
    }
    show(1)
    eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => show(pageNumber))
    showPager([prev, page, next])
  }
  viewer.setDocument(doc)
}
