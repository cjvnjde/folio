import type { Document, Entry } from '../api'
import { colored, coloredBlock, languageOf, mostLines } from '../editor/files/codeText'
import { compilePrint } from '../editor/render/compile'
import { readTable } from '../editor/files/csv'
import { renderChart } from '../editor/charts/drawChart'
import { renderView } from '../editor/views/drawView'
import { icon, type IconName } from '../editor/parts/icons'
import { Lookups } from '../editor/render/lookups'
import { link, markup, type Context, type Print } from '../editor/render/markup'
import { special, type DrawnBlock } from '../editor/render/source'
import { hostedVideo } from '../editor/media/hosted'
import { firstPage } from '../editor/media/pdf'
import { svgImage } from '../editor/parts/svgImage'
import { readText } from '../editor/files/textFile'
import { loadPart } from '../lib/lazyPart'
import { loadScenes } from '../editor/whiteboard/whiteboard'
import type { Vault } from '../sync/types'
import {
  audioPath,
  canvasPath,
  htmlPath,
  imagePath,
  pdfPath,
  sheetPath,
  tablePath,
  textLook,
  videoPath,
} from '../vault/fileTypes'
import { resolve } from '../vault/links'
import { basename } from '../vault/paths'
import { splitTitle, label } from '../vault/titles'
import { named, printed, printedPart } from './source'
import '../editor/render/render.css'

/** Where the notes and files come from. */
export type Source = Pick<Vault, 'entries' | 'read' | 'assetURL'>

/** Marks a picture that is sharp at any size. */
export const vector = 'pdf-vector'

/** The most room that a picture has on a page, in pixels: two thirds of it. */
const highest = 640

/** Waits for a picture. Its own decode() waits for the screen, which stands still in the background. */
export async function loaded(image: HTMLImageElement) {
  if (image.complete && image.naturalWidth) return
  await new Promise<void>((resolve, reject) => {
    image.addEventListener('load', () => resolve(), { once: true })
    image.addEventListener('error', () => reject(new Error('Could not load a picture')), { once: true })
    // One that failed before has no more events.
    if (image.complete) reject(new Error('Could not load a picture'))
  })
}

/** Shows a picture once it has loaded. */
async function show(host: HTMLElement, image: HTMLImageElement, width = 0) {
  await loaded(image)
  const { naturalWidth, naturalHeight } = image
  const room = host.closest('.paper')?.clientWidth || naturalWidth
  // It has to fit on a page. An SVG can come without a size.
  const across = Math.min(
    width || naturalWidth || room,
    room,
    (highest * naturalWidth) / naturalHeight || room,
  )
  image.style.width = `${across}px`
  host.replaceChildren(image)
}

function pictureOf(src: string, alt: string) {
  const image = new Image()
  image.alt = alt
  image.src = src
  return image
}

/** A canvas as a picture. */
export async function canvasPicture(canvas: HTMLCanvasElement, alt: string, signal: AbortSignal) {
  // Browsers put off toBlob until they have nothing else to do, which adds up for many icons.
  if (canvas.width * canvas.height < small) return pictureOf(canvas.toDataURL(), alt)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve))
  signal.throwIfAborted()
  if (!blob) throw new Error('Could not draw a picture for the PDF')
  const url = URL.createObjectURL(blob)
  signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true })
  return pictureOf(url, alt)
}

const small = 600_000

/** One line for what has no place on paper. */
function line(host: HTMLElement, symbol: IconName, name: string, address?: string, inline?: boolean) {
  const row = document.createElement('span')
  row.className = inline ? 'pdf-name is-inline' : 'pdf-name'
  const text = document.createElement(address ? 'a' : 'span')
  if (text instanceof HTMLAnchorElement) text.href = address!
  text.textContent = name
  row.append(icon(symbol), text)
  host.replaceChildren(row)
}

function more(count: number, all: number, what: string) {
  const text = document.createElement('span')
  text.className = 'fr-more'
  text.textContent = `The first ${count.toLocaleString()} of ${all.toLocaleString()} ${what}.`
  return text
}

/** All of a table file, unless that is very long. */
function tableOf(text: string, tabs: boolean) {
  const { rows, width } = readTable(text, tabs)
  const table = document.createElement('table')
  const sections = [table.createTHead(), table.createTBody()]
  for (const [i, { cells }] of rows.slice(0, mostLines + 1).entries()) {
    const row = sections[i ? 1 : 0].insertRow()
    for (let column = 0; column < width; column++) {
      const cell = document.createElement(i ? 'td' : 'th')
      cell.textContent = cells[column] ?? ''
      row.append(cell)
    }
  }
  return rows.length > mostLines + 1 ? [table, more(mostLines, rows.length - 1, 'rows')] : [table]
}

async function codeOf(name: string, text: string) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const block = colored(lines.slice(0, mostLines).join('\n'), await languageOf(name))
  return lines.length > mostLines ? [block, more(mostLines, lines.length, 'lines')] : [block]
}

function printer(ctx: Context, width: number) {
  const { props, signal } = ctx
  const tasks: Promise<unknown>[] = []

  async function file(
    entry: Entry,
    host: HTMLElement,
    { alt, width: chosen, inline }: { alt: string; width: number; inline?: boolean },
  ) {
    const { path } = entry
    const name = basename(path)
    const named = (symbol: IconName) => line(host, symbol, alt || name)
    if (videoPath.test(path)) return named('film')
    if (audioPath.test(path))
      return line(
        host,
        'microphone',
        alt || (inline ? name.replace(/\.[^.]+$/, '') : name),
        undefined,
        inline,
      )
    if (htmlPath.test(path)) return named('fileCode')
    if (imagePath.test(path)) {
      const url = await props.assetURL(entry.id)
      if (!/\.svg$/i.test(path)) return show(host, pictureOf(url, alt), chosen)
      const image = pictureOf(svgImage(await readText(entry.id, props.assetURL, signal), signal), alt)
      image.className = vector
      return show(host, image, chosen)
    }
    if (canvasPath.test(path)) {
      const { readScene, sceneCanvas } = await loadScenes()
      const scene = readScene(await readText(entry.id, props.assetURL, signal))
      const canvas = await sceneCanvas(scene, width)
      if (!canvas) return named('shapes')
      const image = await canvasPicture(canvas, alt || name, signal)
      return show(host, image, canvas.width / sharpness)
    }
    if (pdfPath.test(path)) {
      const { canvas, pages } = await firstPage(await props.assetURL(entry.id), width, sharpness, signal)
      const count = `${alt || name} · ${pages} ${pages === 1 ? 'page' : 'pages'}`
      await show(host, await canvasPicture(canvas, count, signal), canvas.width / sharpness)
      const title = document.createElement('span')
      line(title, 'file', count)
      host.prepend(title)
      host.classList.add('pdf-paper')
      return
    }
    if (sheetPath.test(path)) return sheetOf(entry, host)
    const look = textLook(entry)
    if (!look) return named('paperclip')
    const text = await readText(entry.id, props.assetURL, signal)
    const content = tablePath.test(path) ? tableOf(text, /\.tsv$/i.test(path)) : await codeOf(name, text)
    host.classList.add('fr-preview')
    host.replaceChildren(...content)
  }

  /** All tabs of a sheet, as wide as the page at most. */
  async function sheetOf(entry: Entry, host: HTMLElement) {
    const { entries, assetURL } = props
    const { drawFile } = await loadPart(import('../editor/sheet/sheetDrawing'))
    const tabs = await drawFile(await readText(entry.id, assetURL, signal), {
      path: entry.path,
      entries,
      rows: mostLines,
      columns: 200,
      fit: width,
      find: (target) => resolve(target, true, entry.path, entries),
      read: (other) => readText(other.id, assetURL, signal),
      link: (target, wiki) => link(target, wiki, { ...ctx, path: entry.path }),
    })
    signal.throwIfAborted()
    const named = tabs.length > 1
    host.replaceChildren(
      ...tabs.flatMap(({ name, table, rows }) => {
        const title = document.createElement('span')
        title.className = 'pdf-sheet-name'
        title.textContent = name
        return [
          ...(named ? [title] : []),
          table,
          ...(rows > mostLines ? [more(mostLines, rows, 'rows')] : []),
        ]
      }),
    )
  }

  // A view or a chart. With a mistake in its settings it shows those, as the source does.
  async function block(host: HTMLElement, kind: string, json: string, inside: Context['inside']) {
    const body = document.createElement('div')
    host.className = kind === special.view ? 'fr-view' : 'fr-chart'
    host.append(body)
    let source = json
    try {
      const parsed: DrawnBlock = JSON.parse(json)
      source = parsed.source
      const { table } = parsed
      const doc = { ...props.doc, ...inside }
      if (kind === special.view) await renderView(body, source, { ...props, doc, wait: print.wait }, signal)
      else await renderChart(body, source, signal, (_, changed) => changed(table ?? null))
    } catch {
      signal.throwIfAborted()
      host.className = ''
      host.replaceChildren(colored(source))
    }
  }

  async function code(host: HTMLElement, info: string, source: string, { inside }: Context) {
    if (info === named) return line(host, 'fileCode', source)
    if (info === special.view || info === special.chart) return block(host, info, source, inside)
    host.replaceChildren(await coloredBlock(source, info))
  }

  const print: Print = {
    wait: (task) => void tasks.push(task),
    async note(text, fragment) {
      const part = printedPart(text, fragment)
      return (await compilePrint(part.source, signal, part.fragment)).join('')
    },
    async web(host, url, { alt, width, inline }) {
      if (audioPath.test(url.pathname)) {
        const name = basename(url.pathname) || url.href
        return line(
          host,
          'microphone',
          alt || (inline ? name.replace(/\.[^.]+$/, '') : name),
          url.href,
          inline,
        )
      }
      const video = videoPath.test(url.pathname) || hostedVideo(url.href)
      if (video) return line(host, 'film', alt || url.href, url.href)
      const image = new Image()
      // A picture of another site can only be copied if that site allows it.
      image.crossOrigin = 'anonymous'
      image.referrerPolicy = 'no-referrer'
      image.alt = alt
      image.src = url.href
      await show(host, image, width).catch(() => line(host, 'image', alt || url.href, url.href))
    },
    async file(host, entry, options) {
      try {
        await file(entry, host, options)
      } catch {
        // It is broken, or not on this device while there is no connection.
        signal.throwIfAborted()
        line(host, 'paperclip', options.alt || basename(entry.path))
      }
    },
    name: (host, name) => line(host, 'paperclip', name),
  }
  return {
    ctx: { ...ctx, print, code, whole: true },
    /** Waits until all is drawn, also what a note inside of the note has. */
    finished: async () => {
      while (tasks.length) await tasks.pop()
      signal.throwIfAborted()
    },
  }
}

/** How many dots a picture has for each pixel of the page. */
export const sharpness = 3

/** Draws all of a note in an element of the page. */
export async function drawNote(page: HTMLElement, doc: Document, source: Source, signal: AbortSignal) {
  const { title } = splitTitle(label({ ...doc, kind: 'note' }))
  const heading = document.createElement('h1')
  heading.className = 'pdf-title'
  heading.textContent = title
  const body = document.createElement('div')
  body.className = 'fr-body'
  page.append(heading, body)
  const ctx: Context = {
    props: {
      ...source,
      doc,
      dark: false,
      onLink() {},
      onTag() {},
    },
    path: doc.path,
    lookups: new Lookups(),
    signal,
    trail: [doc.id + '#'],
    remaining: { notes: 200, media: Infinity, formulas: Infinity },
  }
  const { ctx: printing, finished } = printer(ctx, page.clientWidth)
  for (const part of await compilePrint(printed(doc.text), signal)) {
    signal.throwIfAborted()
    const section = document.createElement('div')
    section.className = 'fr-body'
    body.append(section)
    markup(section, part, printing, true)
    await finished()
  }
}
