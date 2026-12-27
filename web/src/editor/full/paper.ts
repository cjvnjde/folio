import type { PDFPageView } from 'pdfjs-dist/web/pdf_viewer.mjs'
import { readStoredJSON, store } from '../../lib/storage'
import { load, source } from '../media/pdf'
import type { FilePlace } from '../parts/fullView'
import type { PaperQuote } from './paperQuotes'
import { findWords, isRepeated, joinLines, linesOf, readLetters, wholeWords } from './paperWords'

// A PDF to read: its text can be selected and searched, its links work, and what the note
// quotes from it is marked.

/** How often some words are in the PDF, and which of these places shows. */
export interface Matches {
  current: number
  total: number
}

/** Selected words, with the number of letters that their page has before them. */
export interface PickedQuote extends PaperQuote {
  page: number
  letters: number
}

interface Events {
  page: (page: number) => void
  matches: (matches: Matches) => void
  failed: (error: unknown) => void
}

// Text that is wider than this takes longer to read.
const widest = 880
const [smallest, largest] = [0.25, 5]

const quoted = 'folio-quoted'
const sought = 'folio-sought'

// Where each PDF was left, as a page and how far down in it.
const placeKey = (id: string) => `folio.paper.${id}`
function keptPlace(id: string) {
  const place = readStoredJSON(placeKey(id))
  if (!Array.isArray(place) || !place.every(Number.isFinite)) return
  return place as [page: number, down: number]
}

// Which place someone chose for words that a page has more than once: the page, and how many
// letters come before. A quote in the note has only its words and the page.
const chosenKey = (id: string) => `folio.paper.${id}.chosen`
type Chosen = [page: number, letters: number]
const mostChosen = 200
function keptChosen(id: string) {
  const list = readStoredJSON(chosenKey(id))
  if (!Array.isArray(list)) return []
  return list.filter(
    (one): one is Chosen => Array.isArray(one) && one.length === 2 && one.every(Number.isFinite),
  )
}

export async function openPaper(
  container: HTMLDivElement,
  id: string,
  url: string,
  signal: AbortSignal,
  events: Events,
) {
  const { getDocument, AnnotationMode, EventBus, LinkTarget, PDFFindController, PDFLinkService, PDFViewer } =
    await load()
  signal.throwIfAborted()
  const task = getDocument(source(url))
  signal.addEventListener('abort', () => void task.destroy(), { once: true })
  const doc = await task.promise
  signal.throwIfAborted()

  const eventBus = new EventBus()
  const linkService = new PDFLinkService({
    eventBus,
    externalLinkTarget: LinkTarget.BLANK,
    externalLinkRel: 'noopener noreferrer',
    ignoreDestinationZoom: true,
  })
  const findController = new PDFFindController({ eventBus, linkService })
  const viewer = new PDFViewer({
    container,
    eventBus,
    linkService,
    findController,
    textLayerMode: 1,
    annotationMode: AnnotationMode.ENABLE,
    annotationEditorMode: -1,
    removePageBorders: true,
    supportsPinchToZoom: false,
    // The page colors what is selected (see full.css). In Firefox the viewer would show a box of
    // its own as well.
    enableSelectionRendering: false,
    abortSignal: signal,
  } as ConstructorParameters<typeof PDFViewer>[0])
  linkService.setViewer(viewer)
  // The toolbar covers the place that the viewer scrolls things to.
  const clear = () => {
    container.scrollTop -= parseFloat(getComputedStyle(container).scrollPaddingTop) || 0
  }
  const toPage = (page: number) => {
    viewer.currentPageNumber = page
    clear()
  }
  linkService.goToDestination = async (destination) => {
    await PDFLinkService.prototype.goToDestination.call(linkService, destination)
    clear()
  }
  findController.scrollMatchIntoView = (match) => {
    const before = container.scrollTop
    PDFFindController.prototype.scrollMatchIntoView.call(findController, match)
    if (container.scrollTop !== before) clear()
  }

  // A page is as wide as the view, times what someone zoomed in or out.
  let zoom = 1
  const natural = () => {
    let width = 0
    for (let index = 0; index < viewer.pagesCount; index++) {
      const page: PDFPageView = viewer.getPageView(index)
      width = Math.max(width, page.width / page.scale)
    }
    return width
  }
  const fitting = () => Math.min(container.clientWidth - 24, widest) / natural()
  function fit() {
    if (signal.aborted || !container.clientWidth || !viewer.pagesCount) return
    const scale = fitting() * zoom
    if (Math.abs(viewer.currentScale - scale) > 0.001) viewer.currentScale = scale
  }
  /** Zooms, and leaves a point of the window where it is. */
  function scale(factor: number, x?: number, y?: number) {
    if (!viewer.pagesCount) return
    const box = container.getBoundingClientRect()
    const next = Math.min(largest, Math.max(smallest, zoom * factor))
    const origin = [x ?? box.left + box.width / 2, y ?? box.top + box.height / 2]
    viewer.updateScale({ scaleFactor: next / zoom, drawingDelay: 200, origin })
    zoom = viewer.currentScale / fitting()
  }

  // What is marked, by page. A page loses its text when it is far away.
  const text = (page: number) => {
    const layer: HTMLElement | undefined = viewer.getPageView(page - 1)?.textLayer?.div
    return layer?.isConnected ? layer : undefined
  }
  let quotes: PaperQuote[] = []
  let chosen = keptChosen(id)
  let wanted: FilePlace | undefined
  const marks = new Map<number, Range[]>()
  const wantedMarks = new Map<number, Range[]>()
  function lettersIn(layer: HTMLElement) {
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    while (walker.nextNode()) nodes.push(walker.currentNode as Text)
    return { nodes, letters: readLetters(nodes.map(({ data }) => data)) }
  }
  function ranges(page: number, layer: HTMLElement, words: string[]) {
    const { nodes, letters } = lettersIn(layer)
    const here = chosen.filter(([other]) => other === page).map(([, at]) => at)
    return words.flatMap((part) =>
      findWords(letters, part, here).map(({ from, to }) => {
        const range = new Range()
        range.setStart(nodes[from[0]], from[1])
        range.setEnd(nodes[to[0]], to[1])
        return range
      }),
    )
  }
  function draw(name: string, marks: Map<number, Range[]>) {
    // An older browser shows the page without them.
    if (typeof Highlight !== 'undefined')
      CSS.highlights.set(name, new Highlight(...[...marks.values()].flat()))
  }
  function markPage(page: number) {
    const layer = text(page)
    const here = quotes.filter((quote) => (quote.page ?? page) === page).map(({ words }) => words)
    marks.set(page, layer ? ranges(page, layer, here) : [])
    const seek = layer && wanted?.words && wanted.page === page
    wantedMarks.set(page, seek ? ranges(page, layer, [wanted!.words!]) : [])
  }
  function drawMarks() {
    draw(quoted, marks)
    draw(sought, wantedMarks)
  }
  /** Scrolls to the words that a link leads to, once their page has its text. */
  let arriving = false
  function arrive() {
    const [range] = (arriving && wanted?.page && wantedMarks.get(wanted.page)) || []
    if (!range) return
    arriving = false
    const { top } = range.getBoundingClientRect()
    container.scrollTop += top - container.getBoundingClientRect().top - container.clientHeight / 3
  }

  const ready = new Promise<void>((resolve) =>
    eventBus.on('pagesloaded', () => {
      fit()
      resolve()
    }),
  )
  eventBus.on('pagesinit', fit)
  eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => events.page(pageNumber))
  eventBus.on('pagerendered', ({ error }: { error?: unknown }) => {
    if (error && !signal.aborted) events.failed(new Error('This page of the PDF cannot be shown.'))
  })
  eventBus.on('textlayerrendered', ({ pageNumber }: { pageNumber: number }) => {
    markPage(pageNumber)
    drawMarks()
    arrive()
  })
  // The search puts elements into the text, so the marks are somewhere else after it.
  eventBus.on('updatetextlayermatches', ({ pageIndex }: { pageIndex: number }) => {
    if (pageIndex < 0) for (const page of marks.keys()) markPage(page)
    else markPage(pageIndex + 1)
    drawMarks()
  })
  const count = ({ matchesCount }: { matchesCount: Matches }) => events.matches(matchesCount)
  eventBus.on('updatefindmatchescount', count)
  eventBus.on('updatefindcontrolstate', count)

  viewer.setDocument(doc)
  linkService.setDocument(doc)
  await ready
  signal.throwIfAborted()

  const resized = new ResizeObserver(fit)
  resized.observe(container)
  const page = () => viewer.getPageView(viewer.currentPageNumber - 1).div as HTMLElement
  let left = 0
  const leave = () => {
    const { offsetTop, clientHeight } = page()
    const down = (container.scrollTop - offsetTop) / clientHeight
    store(placeKey(id), JSON.stringify([viewer.currentPageNumber, Number(down.toFixed(3))]))
  }
  container.addEventListener(
    'scroll',
    () => {
      clearTimeout(left)
      left = window.setTimeout(leave, 300)
    },
    { passive: true, signal },
  )
  container.addEventListener(
    'wheel',
    (event) => {
      // A pinch on a trackpad comes with Ctrl.
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      scale(Math.exp(-event.deltaY / (event.deltaMode ? 6 : 120)), event.clientX, event.clientY)
    },
    { passive: false, signal },
  )
  let pinch = 0
  const distance = ({ touches: [a, b] }: TouchEvent) =>
    Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
  container.addEventListener(
    'touchmove',
    (event) => {
      if (event.touches.length !== 2) return
      event.preventDefault()
      const [a, b] = event.touches
      const now = distance(event)
      if (pinch) scale(now / pinch, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2)
      pinch = now
    },
    { passive: false, signal },
  )
  for (const type of ['touchstart', 'touchend', 'touchcancel'] as const)
    container.addEventListener(type, () => (pinch = 0), { passive: true, signal })

  signal.addEventListener(
    'abort',
    () => {
      clearTimeout(left)
      resized.disconnect()
      viewer.setDocument(null)
      linkService.setDocument(null)
      CSS.highlights?.delete(quoted)
      CSS.highlights?.delete(sought)
    },
    { once: true },
  )

  /** Goes to a page, and marks some words there. */
  function go(place: FilePlace) {
    if (!place.page || place.page > doc.numPages) return
    wanted = place
    arriving = !!place.words
    toPage(place.page)
    for (const page of wantedMarks.keys()) markPage(page)
    drawMarks()
    arrive()
  }
  const before = keptPlace(id)
  if (before && before[0] >= 1 && before[0] <= doc.numPages) {
    viewer.currentPageNumber = before[0]
    const { offsetTop, clientHeight } = page()
    container.scrollTop = offsetTop + before[1] * clientHeight
  } else container.scrollTop = 0

  return {
    pages: doc.numPages,
    page: viewer.currentPageNumber,
    go,
    turn(by: number) {
      toPage(viewer.currentPageNumber + by)
    },
    zoom: (factor: number) => scale(factor),
    /** Marks what the note quotes. */
    mark(next: PaperQuote[]) {
      quotes = next
      for (const page of marks.keys()) markPage(page)
      drawMarks()
    },
    /** Finds words in the whole PDF. With a direction it goes to the next or the last place. */
    find(query: string, direction?: 'next' | 'previous') {
      if (!query) return eventBus.dispatch('findbarclose', { source: container })
      eventBus.dispatch('find', {
        source: container,
        type: direction ? 'again' : '',
        query,
        highlightAll: true,
        findPrevious: direction === 'previous',
      })
    },
    /** Remembers which place is meant by words that were selected, if the page has them twice. */
    choose({ words, page, letters }: PickedQuote) {
      const layer = text(page)
      if (!layer || !isRepeated(lettersIn(layer).letters, words)) return
      chosen = [...chosen.slice(1 - mostChosen), [page, letters]]
      store(chosenKey(id), JSON.stringify(chosen))
    },
    /** The words of a selection, without the breaks of its lines. */
    words(selection: Selection): PickedQuote | undefined {
      const at = (node: Node) => {
        const element = node instanceof Element ? node : node.parentElement
        return element?.closest<HTMLElement>('.page')
      }
      const { startContainer, startOffset, endContainer, endOffset } = selection.getRangeAt(0)
      const page = at(startContainer)
      // A selection that ends inside a word means all of it.
      const before = startContainer instanceof Text ? startContainer.data.slice(0, startOffset) : ''
      const after = endContainer instanceof Text ? endContainer.data.slice(endOffset) : ''
      const selected = wholeWords(before, selection.toString(), after)
      const layer = page?.querySelector('.textLayer')
      if (!layer) return
      const words = joinLines(selected, linesOf(layer))
      const above = new Range()
      above.setStart(layer, 0)
      above.setEnd(startContainer, startOffset)
      const letters = readLetters([above.toString()]).text.length
      return words ? { words, page: Number(page!.dataset.pageNumber), letters } : undefined
    },
  }
}
export type Paper = Awaited<ReturnType<typeof openPaper>>
