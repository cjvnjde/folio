import type { Entry } from '../api'
import { findPage, pageIn } from '../vault/address'
import { label } from '../vault/titles'
import { canvasPicture, loaded, sharpness, vector } from './draw'
import { missingIn } from './letters'

// Turns what is drawn on the page into what the PDF can have. A PDF has text, lines, boxes and
// pictures, but no buttons, and nothing in it may lead to this Folio.

function replace(element: Element, tag: 'span' | 'h1') {
  const plain = document.createElement(tag)
  plain.className = element.className
  plain.append(...element.childNodes)
  element.replaceWith(plain)
  return plain
}

// Addresses of this Folio are of no use to anyone else, and say where it is.
function unlink(link: HTMLAnchorElement, entries: Entry[]) {
  if (/^mailto:/i.test(link.protocol)) return
  if (/^https?:$/.test(link.protocol) && link.origin !== location.origin) return
  const text = replace(link, 'span')
  if (!text.textContent.includes(location.host)) return
  const page = pageIn(link)
  const entry = page && findPage(page, entries)
  text.textContent = entry ? label(entry) : 'Folio'
}

/** Leaves out what only works in the app. */
export function plain(page: HTMLElement, entries: Entry[]) {
  for (const extra of page.querySelectorAll(
    '.fr-block-tools, .fr-arrow, .folio-mic, .katex-mathml, .view-card-menu, .view-calendar > header > button',
  ))
    extra.remove()
  for (const details of page.querySelectorAll('details')) details.open = true
  for (const link of page.querySelectorAll('a')) unlink(link, entries)
  for (const button of page.querySelectorAll('button')) replace(button, 'span').classList.remove('fr-link')
  capitals(page)
  tabs(page)
}

// The library draws the letters as they are in the page, and not as the styles make them.
function capitals(page: HTMLElement) {
  for (const element of page.querySelectorAll(
    '.callout-name, .fr-view th, .view-value-name, .view-calendar h3, .view-day-list h3',
  )) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    let text = walker.nextNode() as Text | null
    while (text && !text.data) text = walker.nextNode() as Text | null
    if (!text) continue
    const rest = text.data.slice(1)
    text.data =
      text.data[0].toUpperCase() + (element.className === 'callout-name' ? rest.toLowerCase() : rest)
  }
}

// A font has no letter for a tab.
function tabs(page: HTMLElement) {
  for (const code of page.querySelectorAll('pre')) {
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
    let column = 0
    while (walker.nextNode()) {
      const text = walker.currentNode as Text
      const spaced = text.data.replace(/[^\t\n]+|[\t\n]/g, (part) => {
        const put = part === '\t' ? ' '.repeat(tab - (column % tab)) : part
        column = part === '\n' ? 0 : column + put.length
        return put
      })
      if (spaced !== text.data) text.data = spaced
    }
  }
}
const tab = 4

const shapes = 'http://www.w3.org/2000/svg'

function box(checked: boolean) {
  const svg = document.createElementNS(shapes, 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('class', 'pdf-box')
  svg.innerHTML = checked
    ? '<rect x="0.5" y="0.5" width="15" height="15" rx="4" fill="#2876dc"/><path d="M4.4 8.3l2.5 2.5 4.8-5.3" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>'
    : '<rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.75" fill="#fff" stroke="#8c8c89" stroke-width="1.2"/>'
  return svg
}

// Styles of the page don't reach into a picture, so it takes along what it has of them.
function pictureOfShapes(svg: SVGSVGElement) {
  const { width, height } = svg.getBoundingClientRect()
  const style = getComputedStyle(svg)
  const copy = svg.cloneNode(true) as SVGSVGElement
  copy.setAttribute('xmlns', shapes)
  copy.setAttribute('width', String(width))
  copy.setAttribute('height', String(height))
  copy.style.color = style.color
  const source = new XMLSerializer()
    .serializeToString(copy)
    .replace(/var\((--[\w-]+)\)/g, (_, name: string) => style.getPropertyValue(name).trim())
  const image = new Image()
  image.src = `data:image/svg+xml,${encodeURIComponent(source)}`
  image.className = `${svg.getAttribute('class') ?? ''} ${vector}`
  image.alt = svg.getAttribute('aria-label') ?? ''
  image.style.width = `${width}px`
  image.style.height = `${height}px`
  return image
}

// No device draws more dots than this in one picture. Phones have the lowest limit.
const mostDots = 16_000_000

// A PDF has pictures of dots. Each has as many as it needs for its size on the page.
async function redraw(image: HTMLImageElement, signal: AbortSignal) {
  await loaded(image)
  const { width, height } = image.getBoundingClientRect()
  const { naturalWidth, naturalHeight } = image
  if (!width || !height || !naturalWidth || !naturalHeight) return
  const isVector = image.classList.contains(vector) || !!image.closest('.fr-diagram')
  // What the picture shows can be narrower than its place.
  const shown = Math.min(width / naturalWidth, height / naturalHeight)
  const fills = getComputedStyle(image).objectFit === 'cover'
  const wanted = sharpness * (fills ? Math.max(width / naturalWidth, height / naturalHeight) : shown)
  const scale = Math.min(
    isVector ? wanted : Math.min(1, wanted),
    Math.sqrt(mostDots / (naturalWidth * naturalHeight)),
  )
  if (!isVector && scale > 0.8) return
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(naturalHeight * scale))
  const context = canvas.getContext('2d')!
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const smaller = await canvasPicture(canvas, image.alt, signal)
  await loaded(smaller)
  image.style.width = `${width}px`
  image.style.height = `${height}px`
  image.src = smaller.src
  await loaded(image)
}

/** Turns everything that is not text into pictures of the right size. */
export async function pictures(page: HTMLElement, signal: AbortSignal) {
  for (const input of page.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
    input.replaceWith(box(input.checked))
  for (const svg of page.querySelectorAll('svg')) svg.replaceWith(pictureOfShapes(svg))
  for (const image of page.querySelectorAll('img')) {
    signal.throwIfAborted()
    // One that can't be shown leaves its place empty.
    await redraw(image, signal).catch(() => signal.throwIfAborted())
  }
}

/** Makes wide tables and equations as narrow as the page. */
export function fit(page: HTMLElement) {
  for (const wide of page.querySelectorAll<HTMLElement>('table, .katex-display > .katex')) {
    const room = wide.parentElement!.clientWidth
    const size = parseFloat(getComputedStyle(wide).fontSize)
    for (let part = 1; wide.scrollWidth > room + 1 && part > 0.55; part -= 0.05)
      wide.style.fontSize = `${size * part}px`
    if (wide.scrollWidth > room + 1) wide.classList.add('pdf-tight')
  }
}

/** Marks the letters that a font of the PDF doesn't have, so that each stretch has an element. */
export function splitLetters(
  page: HTMLElement,
  fontOf: (family: string) => ((char: number) => boolean) | undefined,
) {
  const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT)
  const found: { text: Text; runs: [number, number][] }[] = []
  while (walker.nextNode()) {
    const text = walker.currentNode as Text
    if (!/\P{ASCII}/u.test(text.data)) continue
    const has = fontOf(getComputedStyle(text.parentElement!).fontFamily.split(',')[0].replace(/['"]/g, ''))
    const runs = has ? missingIn(text.data, has) : []
    if (runs.length) found.push({ text, runs })
  }
  for (const { text, runs } of found)
    for (const [from, to] of runs.reverse()) {
      if (to < text.length) text.splitText(to)
      const run = document.createElement('span')
      const part = from ? text.splitText(from) : text
      part.replaceWith(run)
      run.append(part)
    }
}

/**
 * A line through or under a text also goes over the links and the bold words in it. The library
 * only looks at the element that a word is in.
 */
export function continueLines(page: HTMLElement) {
  for (const element of page.querySelectorAll<HTMLElement>('* > *')) {
    const around = getComputedStyle(element.parentElement!).textDecorationLine
    if (!around || around === 'none' || element instanceof SVGElement) continue
    const { textDecorationLine: own, display } = getComputedStyle(element)
    if (/^(?:none|inline-)/.test(display)) continue
    const lines = new Set([...around.split(' '), ...own.split(' ')].filter((line) => line && line !== 'none'))
    element.style.textDecorationLine = [...lines].join(' ')
  }
}

/**
 * A space at the end of a line takes no room. When it is the first letter of a text, such as
 * after a link, the library would put it in front of the next line.
 */
export function splitSpaces(page: HTMLElement) {
  const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  const found: Text[] = []
  while (walker.nextNode()) {
    const text = walker.currentNode as Text
    if (!/^\s+\S/.test(text.data)) continue
    range.setStart(text, 0)
    range.setEnd(text, 1)
    if (!range.getBoundingClientRect().width) found.push(text)
  }
  for (const text of found) text.splitText(text.data.search(/\S/))
}
