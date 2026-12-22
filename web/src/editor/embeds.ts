import DOMPurify from 'dompurify'
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import pdfRenderer from 'pdfjs-dist/build/pdf.renderer.min.mjs?url'
import { linkPath } from '../paths'
import type { Entry, Vault } from '../types'
import { blockTools, iconButton } from './blockTools'
import { hostedVideo, poster, type HostedVideo } from './hosted'
import { htmlLimit, htmlPreview } from './htmlPreview'
import { zoom } from './lightbox'
import { PreviewSizes, resizable } from './resize'
import { firstFrame, playButton, stillSize, unload } from './video'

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
  const { paths, names } = index(entries)
  if (target.trim().startsWith('#')) {
    const current = paths.get(sourcePath)
    return current ? [current] : []
  }
  const location = linkPath(target, wiki, sourcePath)
  if (!location) return []
  const { path, sibling } = location
  const explicit = paths.get(path) ?? paths.get(path + '.md')
  if (explicit) return [explicit]
  if (!sibling) return []
  const nearby = paths.get(sibling) ?? paths.get(sibling + '.md')
  if (nearby) return [nearby]
  return names.get(path) ?? names.get(path + '.md') ?? []
}

/** Whether a link to a file in the vault leads nowhere. */
export function missing(target: string, wiki: boolean, sourcePath: string, entries: Entry[]) {
  return entries.length > 0 && !resolve(target, wiki, sourcePath, entries).length
}

/** Rendered links keep their elements when another note appears or goes away. */
export function refreshLinks(host: HTMLElement, entries: Entry[]) {
  for (const link of host.querySelectorAll<HTMLElement>('.fr-link')) {
    const { noteTarget, wiki, noteSource } = link.dataset
    if (noteSource !== undefined)
      link.classList.toggle('is-missing', missing(noteTarget!, wiki === 'true', noteSource, entries))
  }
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
export const videoPath = /\.(?:mp4|m4v|webm|ogv|mov)$/i
// A video shows as a picture too: its first frame, with a button to play it.
export const picturePath = new RegExp(`${imagePath.source}|${videoPath.source}`, 'i')
// Whether a link in a note leads to a video, in the vault or on the web.
export const isVideoLink = (target: string) =>
  videoPath.test(target.split(/[?#]/, 1)[0]) || !!hostedVideo(target)
// The same types for a file picker. A phone then converts its photos to one of them.
export const pictureTypes =
  'image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/avif,' +
  'video/mp4,video/x-m4v,video/webm,video/ogg,video/quicktime'

// Natural picture sizes by asset hash or URL, or by ID while an upload has no
// hash yet. A picture reserves its final shape before it decodes, so the page
// doesn't shift when it arrives.
const natural = new Map<string, [number, number]>()
export function rememberPicture(key: string, width: number, height: number) {
  if (!key || !(width > 0) || !(height > 0)) return
  natural.delete(key)
  natural.set(key, [width, height])
  if (natural.size > 2000) natural.delete(natural.keys().next().value!)
}

export interface ImageOptions {
  alt: string
  width: number
  video?: boolean
  // Another site that plays this video. The address is then not of the picture.
  hosted?: HostedVideo
  // Identifies the picture's bytes for the natural size cache.
  key?: string
  open?: () => void
  edit?: () => void
  allowHtml?: boolean
  connectData?: () => MessagePort | undefined
  comment?: () => void
  // Open the drawing tools. Only offered for PNG, JPEG and WebP files in the vault.
  draw?: () => void
}

// Holds the place of a video's picture until its address is known. Without a
// source, an image would show as a broken one.
const empty = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"/>')}`

export function picture(host: HTMLElement, url: string, options: ImageOptions, signal: AbortSignal) {
  const { hosted } = options
  const video = options.video || !!hosted
  const image = options.video ? firstFrame(url, options.alt) : new Image()
  image.className = 'fr-loading'
  const key = options.key ?? url
  const loaded = () => {
    image.classList.remove('fr-loading')
    const [width, height] = stillSize(image)
    rememberPicture(key, width, height)
    if (width) shape(width, height)
  }
  const load = (src?: string) => {
    image.addEventListener(options.video ? 'loadedmetadata' : 'load', loaded, { once: true, signal })
    if (src) image.src = src
  }
  image.draggable = false
  if (image instanceof HTMLImageElement) {
    image.alt = options.alt
    image.referrerPolicy = 'no-referrer'
  }
  if (hosted) {
    image.dataset.player = hosted.player
    if (hosted.size) {
      image.dataset.size = hosted.size.join('x')
      image.style.aspectRatio = hosted.size.join(' / ')
      image.style.objectFit = 'cover'
    }
  }
  const known = natural.get(key) ?? (hosted && [1280, 720])
  // A gallery gives its pictures one height, but doesn't blow small ones up or
  // let wide ones leave the page.
  const shape = (width: number, height: number) => {
    image.style.setProperty('--tall', ((options.width || width) * height) / width + 'px')
    image.style.setProperty('--ratio', String(width / height))
  }
  if (known) shape(...known)
  if (options.width) {
    image.width = options.width
    if (known) image.height = Math.round((options.width * known[1]) / known[0])
  } else if (known) {
    image.width = known[0]
    image.height = known[1]
  }
  image.onerror = () => {
    if (!video) return errorMessage(host, `Image unavailable: ${options.alt}`)
    // The file may well be fine, but not for this browser.
    errorMessage(host, `Video unavailable${hosted ? '' : ' or unsupported by this browser'}: ${options.alt}`)
    if (options.open) host.append(action('Open original', options.open))
  }
  signal.addEventListener(
    'abort',
    () => {
      if (image instanceof HTMLVideoElement) return unload(image)
      image.onerror = null
      image.removeAttribute('src')
    },
    { once: true },
  )
  const picture = document.createElement('span')
  picture.className = 'fr-picture'
  picture.ondblclick = (event) => {
    if ((event.target as Element).closest('button, a')) return
    event.preventDefault()
    event.stopPropagation()
    zoom(image)
  }
  const controls = blockTools(video ? 'video' : 'image', {
    // A video has its button in the middle of the picture.
    primary: video
      ? undefined
      : iconButton('Zoom image', 'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M16 16l6 6M7 10h6m-3-3v6', () =>
          zoom(image),
        ),
    comment: options.comment,
    draw: options.draw,
    edit: options.edit,
    editing: !!host.closest('.fr-editing'),
  })
  // Keep the image toolbar outside the horizontal scroll container.
  const frame = host.closest('.fr-frame')
  const toolbar = frame?.querySelector(':scope > .fr-block-tools')
  if (
    toolbar &&
    host.matches('.fr-body > .fr-embed:only-child, .fr-body > .fr-embed:only-child > .fr-media')
  ) {
    toolbar.replaceWith(controls)
    picture.append(image)
  } else picture.append(controls, image)
  if (video) picture.append(playButton(() => zoom(image)))
  if (hosted) {
    image.src = empty
    poster(hosted).then(
      (src) => {
        if (!signal.aborted) load(src)
      },
      () => {
        if (!signal.aborted) image.dispatchEvent(new Event('error'))
      },
    )
  } else load(options.video ? undefined : url)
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
  const video = videoPath.test(name)
  // A video in a note is a picture. On a page of its own it plays in place.
  const still = image || (video && !!options)
  const content = document.createElement('span')
  content.className = 'fr-media'
  host.replaceChildren(content)
  let actions: HTMLElement | undefined
  if (!still || !options) {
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
    if (still) {
      if (image && entry.size > (type === 'svg' ? 768 * 1024 : 32 * 1024 ** 2))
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
          video,
          key: entry.hash || entry.id,
          open: options?.open,
          edit: options?.edit,
          comment: options?.comment,
          draw: /^(?:png|jpe?g|webp)$/.test(type) ? options?.draw : undefined,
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
      const frame = htmlPreview(source, options?.connectData)
      frame.title = options?.alt || name
      content.replaceChildren(frame)
    } else if (audio || video) {
      const player = document.createElement(video ? 'video' : 'audio')
      player.controls = true
      player.preload = 'metadata'
      player.setAttribute('aria-label', name)
      player.onerror = () => errorMessage(content, 'Media unavailable or unsupported by this browser')
      signal.addEventListener('abort', () => unload(player), { once: true })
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
