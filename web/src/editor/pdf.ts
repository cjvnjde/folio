import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import pdfRenderer from 'pdfjs-dist/build/pdf.renderer.min.mjs?url'
import { iconButton, showError } from './blockTools'

/** Shows the pages of a PDF, one at a time. If there are several, `showPager` gets what turns them. */
export async function pdf(
  host: HTMLElement,
  url: string,
  name: string,
  signal: AbortSignal,
  showPager: (pager: HTMLElement[]) => void,
) {
  // Only a PDF preview should load the PDF.js runtime and its local workers.
  const { getDocument, GlobalWorkerOptions, AnnotationMode } = await import('pdfjs-dist')
  signal.throwIfAborted()
  GlobalWorkerOptions.workerSrc = pdfWorker
  GlobalWorkerOptions.rendererSrc = pdfRenderer
  const task = getDocument({
    url,
    enableXfa: false,
    verbosity: 0,
    useWasm: false,
    useWorkerFetch: false,
    maxImageSize: 16_000_000,
    canvasMaxAreaInBytes: 32_000_000,
  })
  const stop = () => {
    signal.removeEventListener('abort', stop)
    void task.destroy()
  }
  signal.addEventListener('abort', stop, { once: true })
  const timeout = window.setTimeout(() => {
    stop()
    showError(host, 'PDF took too long to load')
  }, 15_000)
  const doc = await task.promise.finally(() => clearTimeout(timeout))
  signal.throwIfAborted()
  const page = document.createElement('span')
  page.className = 'fr-page'
  page.setAttribute('aria-live', 'polite')
  const canvas = document.createElement('canvas')
  canvas.role = 'img'
  let current = 1
  const prev = iconButton('Previous page', 'chevronLeft', () => void draw(current - 1))
  const next = iconButton('Next page', 'chevronRight', () => void draw(current + 1))
  host.replaceChildren(canvas)
  if (doc.numPages > 1) showPager([prev, page, next])
  async function draw(number: number) {
    prev.disabled = next.disabled = true
    page.textContent = `${number} / ${doc.numPages}`
    canvas.setAttribute('aria-label', `${name}, page ${number} of ${doc.numPages}`)
    const timer = window.setTimeout(() => {
      stop()
      showError(host, 'PDF page took too long to render')
    }, 12_000)
    try {
      const item = await doc.getPage(number)
      signal.throwIfAborted()
      const original = item.getViewport({ scale: 1 })
      const viewport = item.getViewport({
        scale: Math.min(1800 / original.width, 2560 / original.height, 3),
      })
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      await item.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE }).promise
      item.cleanup()
      // As with a picture: its width can follow from its shape.
      canvas.dispatchEvent(new Event('load'))
      current = number
      prev.disabled = current === 1
      next.disabled = current === doc.numPages
    } catch {
      if (!signal.aborted) {
        stop()
        showError(host, 'Cannot render this PDF page')
      }
    } finally {
      clearTimeout(timer)
    }
  }
  await draw(1)
}
