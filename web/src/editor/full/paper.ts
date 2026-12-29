import type { PDFPageView } from 'pdfjs-dist/web/pdf_viewer.mjs'
import type { Frame } from '../../api'
import { actsSoFar, isAway } from '../../lib/ownerActs'
import { partKey } from '../../markdown/passages'
import { keepState, readState, watchState } from '../../sync/appState'
import { load, source } from '../media/pdf'
import { boxIn, isInside, lineBoxes, place, rectOf } from '../parts/boxes'
import type { FilePlace } from '../parts/fullView'
import { partBoxes } from '../parts/partFrames'
import { partMarks, type PartMark } from '../parts/partMarks'
import type { PaperQuote } from './paperQuotes'
import { findWords, isRepeated, joinLines, linesOf, readLetters, wholeWords } from './paperWords'

// A PDF to read: its text can be selected and searched, its links work, and what the note
// quotes from it is marked, and what the chat points at.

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

/** Something that is marked on a page: a quote of the note, a part of the chat, or what a link leads to. */
export interface Mark {
  boxes: Frame[]
  quote?: PaperQuote
  part?: PartMark
}
const isSought = ({ quote, part }: Mark) => !quote && !part
/** Whether a part is the place that something leads to. */
const isAt = ({ page, quote, frame }: PartMark, place: FilePlace) =>
  page === place.page &&
  (place.frame
    ? !!frame && Object.entries(place.frame).every(([side, value]) => frame[side as keyof Frame] === value)
    : !frame && quote === place.words)

// Where each PDF was left on any device, as a page and how far down in it.
const placeKey = (id: string) => `paper:${id}`
function keptPlace(id: string) {
  const place = readState(placeKey(id))
  if (!Array.isArray(place) || !place.every(Number.isFinite)) return
  return place as [page: number, down: number]
}

const bottomSpace = (element: Element) =>
  parseFloat(getComputedStyle(element).getPropertyValue('--bottom-space')) || 0

// Which place someone chose for words that a page has more than once: the page, and how many
// letters come before. A quote in the note has only its words and the page.
const chosenKey = (id: string) => `chosen:${id}`
type Chosen = [page: number, letters: number]
const mostChosen = 200
function keptChosen(id: string) {
  const list = readState(chosenKey(id))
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
  // The header covers the place that the viewer scrolls things to.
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
  const pageAt = (page: number): HTMLElement | undefined => viewer.getPageView(page - 1)?.div
  let quotes: PaperQuote[] = []
  let parts: PartMark[] = []
  let chosen = keptChosen(id)
  let wanted: FilePlace | undefined
  const marks = new Map<number, Mark[]>()
  function lettersIn(layer: HTMLElement) {
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    while (walker.nextNode()) nodes.push(walker.currentNode as Text)
    return { nodes, letters: readLetters(nodes.map(({ data }) => data)) }
  }
  /** Finds words on a page whose text is there. */
  function finder(page: number) {
    const layer = text(page)
    if (!layer) return () => []
    const area = pageAt(page)!.getBoundingClientRect()
    const { nodes, letters } = lettersIn(layer)
    const here = chosen.filter(([other]) => other === page).map(([, at]) => at)
    return (words: string) =>
      findWords(letters, words, here).flatMap(({ from, to }) => {
        const range = new Range()
        range.setStart(nodes[from[0]], from[1])
        range.setEnd(nodes[to[0]], to[1])
        return lineBoxes(range.getClientRects()).map((line) => boxIn(area, line))
      })
  }
  function marksOn(page: number): Mark[] {
    const find = finder(page)
    const pointed = parts
      .filter((part) => part.page === page)
      .map((part) => ({ part, boxes: part.frame ? [part.frame] : find(part.quote) }))
    const found: Mark[] = quotes
      .filter((quote) => (quote.page ?? page) === page)
      .map((quote) => ({ quote, boxes: find(quote.words) }))
    if (wanted?.page === page && !parts.some((part) => isAt(part, wanted!))) {
      const { frame, words } = wanted
      if (frame || words) found.push({ boxes: frame ? [frame] : find(words!) })
    }
    return [...found, ...pointed].filter(({ boxes }) => boxes.length)
  }
  /** Draws what is marked on a page. The viewer clears a page that is far away or changes its size. */
  function drawPage(page: number, again = true) {
    const element = pageAt(page)
    if (!element) return
    if (again || !marks.has(page)) marks.set(page, marksOn(page))
    const { onPage: lit } = partMarks()
    element.querySelector(':scope > .paper-marks')?.remove()
    const layer = document.createElement('div')
    layer.className = 'paper-marks'
    // Two colors on the same words would be a third one.
    const blue = marks
      .get(page)!
      .flatMap(({ part, boxes }) => (part && !part.sent && !part.frame ? boxes : []))
    for (const { boxes, quote, part } of marks.get(page)!)
      if (part) layer.append(...partBoxes(part, boxes, lit))
      else
        for (const box of boxes) {
          if (blue.some((other) => isInside(box, other))) continue
          const mark = document.createElement('span')
          mark.className = quote ? 'paper-quote' : 'paper-sought'
          place(mark, box)
          layer.append(mark)
        }
    if (layer.childElementCount) element.append(layer)
  }
  const drawPages = () => {
    for (const page of marks.keys()) drawPage(page)
  }
  /** Scrolls to what a link leads to, once its page has its text. */
  let arriving = false
  function arrive() {
    const page = arriving && wanted?.page
    if (!page) return
    const all = marks.get(page)
    const mark = all?.find(({ part }) => part && isAt(part, wanted!)) ?? all?.find((mark) => isSought(mark))
    if (!mark) return
    arriving = false
    const { top } = rectOf(pageAt(page)!.getBoundingClientRect(), mark.boxes[0])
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
  eventBus.on('pagerendered', ({ pageNumber, error }: { pageNumber: number; error?: unknown }) => {
    if (error && !signal.aborted) events.failed(new Error('This page of the PDF cannot be shown.'))
    drawPage(pageNumber, false)
    arrive()
  })
  eventBus.on('textlayerrendered', ({ pageNumber }: { pageNumber: number }) => {
    drawPage(pageNumber)
    arrive()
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
  // The PDF moves by itself while it goes to where it was left. That is no choice of the reader.
  let taken: number | undefined
  const leave = () => {
    if (taken === actsSoFar()) return
    const { offsetTop, clientHeight } = page()
    const down = (container.scrollTop - offsetTop) / clientHeight
    keepState(placeKey(id), [viewer.currentPageNumber, Number(down.toFixed(3))])
  }
  const goBack = () => {
    const [number, down] = keptPlace(id) ?? [0, 0]
    taken = actsSoFar()
    if (number >= 1 && number <= doc.numPages) {
      viewer.currentPageNumber = number
      const { offsetTop, clientHeight } = page()
      container.scrollTop = offsetTop + down * clientHeight
    } else container.scrollTop = 0
  }
  // The owner reads on somewhere else.
  const stopWatching = watchState((key, by) => {
    if (key === placeKey(id) && by === 'device' && isAway()) goBack()
  })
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
      stopWatching()
      resized.disconnect()
      viewer.setDocument(null)
      linkService.setDocument(null)
    },
    { once: true },
  )

  /** Goes to a page, and marks some words or a detail there. */
  function go(place: FilePlace) {
    if (!place.page || place.page > doc.numPages) return
    wanted = place
    taken = undefined
    arriving = !!(place.words || place.frame)
    toPage(place.page)
    drawPages()
    arrive()
  }
  goBack()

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
      drawPages()
    },
    /** Marks what the chat points at. */
    point(next: PartMark[]) {
      parts = next
      drawPages()
    },
    /** Shows on which part the mouse is in the chat. */
    light(lit?: string) {
      for (const box of container.querySelectorAll<HTMLElement>('.part-box[data-part]'))
        box.classList.toggle('is-lit', box.dataset.part === lit)
    },
    /** What is marked below a point of the screen, and where. */
    at(target: EventTarget | null, x: number, y: number) {
      const element = target instanceof Element ? target.closest<HTMLElement>('.page') : null
      if (!element) return
      const area = element.getBoundingClientRect()
      const here = (marks.get(Number(element.dataset.pageNumber)) ?? []).flatMap(({ boxes, ...mark }) =>
        boxes
          .map((box) => ({ ...mark, rect: rectOf(area, box) }))
          .filter(({ rect }) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom),
      )
      return { quote: here.findLast(({ quote }) => quote), part: here.findLast(({ part }) => part)?.part }
    },
    /** Moves a part out from under the chat, which floats over the page and grows with it. */
    uncover(key: string) {
      const move = () => {
        for (const [page, all] of marks) {
          const mark = all.find(({ part }) => part && partKey(part) === key)
          const element = mark && pageAt(page)
          if (!element) continue
          const { bottom } = rectOf(element.getBoundingClientRect(), mark.boxes.at(-1)!)
          const free = container.getBoundingClientRect().bottom - bottomSpace(container) - 16
          if (bottom > free) container.scrollBy({ top: bottom - free })
        }
      }
      // It has its new size after that.
      requestAnimationFrame(() => requestAnimationFrame(move))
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
      keepState(chosenKey(id), chosen)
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
