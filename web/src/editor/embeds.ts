import DOMPurify from 'dompurify'
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import pdfRenderer from 'pdfjs-dist/build/pdf.renderer.min.mjs?url'
import type { Entry, Vault } from '../types'
import { htmlLimit, htmlPreview } from './htmlPreview'
import { PreviewSizes, resizable } from './resize'

interface LinkIndex {
  paths: Map<string, Entry>
  names: Map<string, Entry[]>
}

const indexes = new WeakMap<Entry[], LinkIndex>()

function index(entries: Entry[]) {
  let found = indexes.get(entries)
  if (found) return found
  found = { paths: new Map(), names: new Map() }
  for (const entry of entries) {
    if (entry.deleted || entry.kind === 'folder') continue
    found.paths.set(entry.path, entry)
    const name = entry.path.slice(entry.path.lastIndexOf('/') + 1)
    const group = found.names.get(name)
    if (group) group.push(entry)
    else found.names.set(name, [entry])
  }
  indexes.set(entries, found)
  return found
}

/** A miss, a unique target, or all ambiguous basename matches for the chooser. */
export function resolve(target: string, wiki: boolean, sourcePath: string, entries: Entry[]): Entry[] {
  const raw = target.trim().split(/[?#]/, 1)[0]
  if (/%(?:2f|5c)/i.test(raw)) return []
  let name: string
  try {
    name = decodeURIComponent(raw)
  } catch {
    return []
  }
  if (/^(?:[a-z][a-z\d+.\-]*:|\/\/)|[\\\x00-\x1f]/i.test(name)) return []
  const { paths, names } = index(entries)
  if (!name) {
    const current = paths.get(sourcePath)
    return current && target.trim().startsWith('#') ? [current] : []
  }
  const folder = sourcePath.slice(0, sourcePath.lastIndexOf('/') + 1)
  const relative = !name.startsWith('/') && (!wiki || /^\.{1,2}\//.test(name))
  const parts: string[] = []
  for (const part of ((relative ? folder : '') + name).split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.pop()) return []
    } else parts.push(part)
  }
  const path = parts.join('/')
  const explicit = paths.get(path) ?? paths.get(path + '.md')
  if (explicit) return [explicit]
  if (!wiki || name.includes('/')) return []
  const sibling = paths.get(folder + name) ?? paths.get(folder + name + '.md')
  if (sibling) return [sibling]
  return names.get(name) ?? names.get(name + '.md') ?? []
}

export function action(label: string, click: () => void) {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = label
  button.className = 'fr-action'
  button.onclick = click
  return button
}

export function errorMessage(host: HTMLElement, err: unknown) {
  const message = document.createElement('span')
  message.className = 'fr-error'
  message.role = 'status'
  message.textContent = err instanceof Error ? err.message : String(err)
  host.replaceChildren(message)
}

// No active SVG, external references, stylesheet, SMIL, use or foreignObject.
// The result is never mounted in the page, only decoded in an image context.
const svgTags =
  'svg g defs desc title path rect circle ellipse polyline polygon line text tspan marker linearGradient radialGradient stop clipPath'.split(
    ' ',
  )
const svgAttrs = (
  'xmlns id viewBox width height preserveAspectRatio transform x y x1 y1 x2 y2 cx cy r rx ry dx dy d points ' +
  'fill fill-opacity fill-rule clip-rule clip-path stroke stroke-width stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity ' +
  'opacity color font-family font-size font-weight font-style text-anchor dominant-baseline text-decoration letter-spacing xml:space ' +
  'marker-start marker-mid marker-end markerWidth markerHeight refX refY orient offset stop-color stop-opacity gradientUnits gradientTransform'
).split(' ')

export function svgImage(source: string, signal: AbortSignal) {
  signal.throwIfAborted()
  if (source.length > 768 * 1024) throw new Error('SVG is too large to preview')
  let elements = 0
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '<' && ++elements > 6000) throw new Error('SVG is too complex to preview')
  }
  const template = document.createElement('template')
  template.innerHTML = source
  const fragment = DOMPurify.sanitize(template.content, {
    ALLOWED_TAGS: svgTags,
    ALLOWED_ATTR: svgAttrs,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  })
  const svg = fragment?.firstElementChild
  if (!(svg instanceof SVGSVGElement)) throw new Error('Cannot preview this SVG')
  for (const node of [svg, ...svg.querySelectorAll('*')]) {
    for (const attr of Array.from(node.attributes)) {
      if (/[\\/]|url\s*\(/i.test(attr.value) && !/^url\(#[\w.-]+\)$/.test(attr.value)) {
        node.removeAttribute(attr.name)
      }
    }
  }
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  const url = URL.createObjectURL(
    new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }),
  )
  signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true })
  return url
}

async function pdf(host: HTMLElement, url: string, name: string, signal: AbortSignal) {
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
    errorMessage(host, 'PDF took too long to load')
  }, 15_000)
  const doc = await task.promise.finally(() => clearTimeout(timeout))
  signal.throwIfAborted()
  const controls = document.createElement('span')
  controls.className = 'fr-actions'
  const page = document.createElement('span')
  page.setAttribute('aria-live', 'polite')
  const canvas = document.createElement('canvas')
  canvas.role = 'img'
  let current = 1
  const prev = action('Previous page', () => void draw(current - 1))
  const next = action('Next page', () => void draw(current + 1))
  controls.append(prev, page, next)
  host.replaceChildren(controls, canvas)
  async function draw(number: number) {
    prev.disabled = next.disabled = true
    page.textContent = `Page ${number} of ${doc.numPages}`
    canvas.setAttribute('aria-label', `${name}, ${page.textContent}`)
    const timer = window.setTimeout(() => {
      stop()
      errorMessage(host, 'PDF page took too long to render')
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
      current = number
      prev.disabled = current === 1
      next.disabled = current === doc.numPages
    } catch {
      if (!signal.aborted) {
        stop()
        errorMessage(host, 'Cannot render this PDF page')
      }
    } finally {
      clearTimeout(timer)
    }
  }
  await draw(1)
}

export const imagePath = /\.(?:png|jpe?g|gif|webp|svg|avif)$/i

export interface ImageOptions {
  alt: string
  width: number
  open?: () => void
  edit?: () => void
  allowHtml?: boolean
  comment?: () => void
}

export function iconButton(label: string, path: string, click: () => void) {
  const button = document.createElement('button')
  button.type = 'button'
  button.title = label
  button.setAttribute('aria-label', label)
  button.onclick = click
  // Keep the editor's selection and widget stable until the click lands.
  button.onmousedown = (event) => event.preventDefault()
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const stroke = document.createElementNS(svg.namespaceURI, 'path')
  stroke.setAttribute('d', path)
  svg.append(stroke)
  button.append(svg)
  return button
}

export function commentButton(subject: string, click: () => void) {
  return iconButton(
    'Comment on ' + subject,
    'M21 15a3 3 0 0 1-3 3H9l-5 4v-4a2 2 0 0 1-2-2V6a3 3 0 0 1 3-3h13a3 3 0 0 1 3 3zM7 9h9M7 13h6',
    click,
  )
}

export function sourceButton(label: string, click: () => void) {
  return iconButton(label, 'M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16', click)
}

function zoom(image: HTMLImageElement) {
  // Moving focus into the dialog can replace the editor widget. Keep the
  // lightbox independent of it and do not inherit a wiki thumbnail width.
  const dialog = document.createElement('dialog')
  dialog.className = 'fr-lightbox'
  dialog.setAttribute('aria-label', image.alt || 'Image preview')
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.setAttribute('aria-label', 'Magnify image')
  toggle.setAttribute('aria-pressed', 'false')
  const full = image.cloneNode() as HTMLImageElement
  full.removeAttribute('width')
  toggle.append(full)
  toggle.onclick = () => {
    const large = toggle.classList.toggle('fr-magnified')
    toggle.setAttribute('aria-pressed', String(large))
  }
  const close = () => dialog.close()
  dialog.append(toggle, iconButton('Close image preview', 'M6 6l12 12M6 18L18 6', close))
  dialog.onclick = (event) => {
    if (event.target === dialog) close()
  }
  dialog.onclose = () => {
    window.removeEventListener('popstate', close)
    dialog.remove()
  }
  window.addEventListener('popstate', close)
  document.body.append(dialog)
  dialog.showModal()
}

export function picture(host: HTMLElement, url: string, options: ImageOptions, signal: AbortSignal) {
  const image = new Image()
  image.alt = options.alt
  image.draggable = false
  image.referrerPolicy = 'no-referrer'
  if (options.width) image.width = options.width
  image.onerror = () => errorMessage(host, `Image unavailable: ${options.alt}`)
  signal.addEventListener(
    'abort',
    () => {
      image.onerror = null
      image.removeAttribute('src')
    },
    { once: true },
  )
  const picture = document.createElement('span')
  picture.className = 'fr-picture'
  const controls = document.createElement('span')
  controls.className = 'fr-picture-controls'
  controls.append(
    iconButton('Zoom image', 'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M16 16l6 6M7 10h6m-3-3v6', () =>
      zoom(image),
    ),
  )
  if (options.comment) controls.prepend(commentButton('image', options.comment))
  if (options.edit) {
    const label = host.closest('.fr-editing') ? 'Hide image source' : 'Edit image source'
    const edit = sourceButton(label, options.edit)
    edit.className = 'fr-picture-edit'
    controls.append(edit)
  }
  picture.append(image, controls)
  image.src = url
  host.replaceChildren(picture)
}

export async function asset(
  host: HTMLElement,
  entry: Entry,
  assetURL: Vault['assetURL'],
  signal: AbortSignal,
  options?: ImageOptions,
) {
  const name = entry.path.slice(entry.path.lastIndexOf('/') + 1)
  const type = /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? ''
  const image = imagePath.test(name)
  // A raw <img> in a note or projection never opts an HTML asset into scripts.
  const html = /^(?:html|htm)$/.test(type) && (!options || options.allowHtml)
  const audio = /^(?:mp3|m4a|aac|wav|oga|ogg|flac|opus)$/.test(type)
  const video = /^(?:mp4|m4v|webm|ogv|mov)$/.test(type)
  const content = document.createElement('span')
  content.className = 'fr-media'
  host.replaceChildren(content)
  let actions: HTMLElement | undefined
  if (!image || !options) {
    actions = document.createElement('span')
    actions.className = 'fr-actions'
    const title = document.createElement('span')
    title.className = 'fr-filename'
    const size =
      entry.size < 1024
        ? `${entry.size} B`
        : entry.size < 1024 ** 2
          ? `${(entry.size / 1024).toFixed(1)} KB`
          : `${(entry.size / 1024 ** 2).toFixed(1)} MB`
    title.textContent = `${name} · ${size}`
    actions.append(title)
    if (options?.comment) actions.append(commentButton('attachment', options.comment))
    if (options?.open) actions.append(action('Open original', options.open))
    host.append(actions)
  }
  if (!image && !html && !audio && !video && type !== 'pdf') content.classList.add('fr-file')
  try {
    const url = await assetURL(entry.id)
    signal.throwIfAborted()
    actions?.append(
      action('Download', () => {
        const link = document.createElement('a')
        link.download = name
        link.href = url.startsWith('blob:') ? url : `${url}?download=1`
        link.click()
      }),
    )
    if (image) {
      if (entry.size > 32 * 1024 ** 2 || (type === 'svg' && entry.size > 768 * 1024))
        throw new Error('Image is too large to preview')
      let src = url
      if (type === 'svg') {
        const response = await fetch(url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        })
        if (!response.ok) throw new Error('SVG unavailable')
        src = svgImage(await response.text(), signal)
      }
      picture(
        content,
        src,
        {
          alt: options?.alt || name,
          width: options?.width || 0,
          edit: options?.edit,
          comment: options?.comment,
        },
        signal,
      )
    } else if (html) {
      if (entry.size > htmlLimit) throw new Error('HTML is too large to preview')
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      })
      if (!response.ok) throw new Error('HTML unavailable')
      const source = await response.text()
      signal.throwIfAborted()
      const frame = htmlPreview(source)
      frame.title = options?.alt || name
      content.replaceChildren(frame)
    } else if (audio || video) {
      const player = document.createElement(video ? 'video' : 'audio')
      player.controls = true
      player.preload = 'metadata'
      player.setAttribute('aria-label', name)
      player.onerror = () => errorMessage(content, 'Media unavailable or unsupported by this browser')
      signal.addEventListener(
        'abort',
        () => {
          player.onerror = null
          player.pause()
          player.removeAttribute('src')
          player.load()
        },
        { once: true },
      )
      player.src = url
      content.replaceChildren(player)
    } else if (type === 'pdf') {
      if (entry.size > 64 * 1024 ** 2) throw new Error('PDF is too large to preview')
      await pdf(content, url, name, signal)
    }
  } catch (error) {
    if (!signal.aborted) errorMessage(content, error)
  }
}

export function previewAsset(host: HTMLElement, entry: Entry, assetURL: Vault['assetURL']) {
  const controller = new AbortController()
  host.classList.add('fr-widget', 'fr-asset')
  const frame = document.createElement('span')
  frame.className = 'fr-frame'
  const body = document.createElement('span')
  body.className = 'fr-body'
  frame.append(body)
  host.replaceChildren(frame)
  const sizes = new PreviewSizes(entry.id, 1)
  resizable(frame, sizes.get(0, 'asset'), (size) => sizes.set(0, 1, 'asset', size))
  void asset(body, entry, assetURL, controller.signal)
  return () => {
    controller.abort()
    host.classList.remove('fr-widget', 'fr-asset')
    host.replaceChildren()
  }
}
