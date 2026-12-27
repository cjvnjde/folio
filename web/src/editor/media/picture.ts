import type { Frame } from '../../api'
import { action, blockTools, iconButton, showError } from '../parts/blockTools'
import { framePicture } from './framePicture'
import { poster, type HostedVideo } from './hosted'
import { zoom } from './lightbox'
import { firstFrame, playButton, stillSize, unload } from './video'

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
  /** The ID of its file in the vault. */
  file?: string
  // Identifies the picture's bytes for the natural size cache.
  key?: string
  open?: () => void
  edit?: () => void
  allowHtml?: boolean
  connectData?: () => MessagePort | undefined
  comment?: () => void
  /** Takes it to the chat of the note, or only a detail of it. */
  chat?: (frame?: Frame) => void
  /** Whether a detail of it can go there. */
  frames?: boolean
  // Open the drawing tools. Only offered for PNG, JPEG and WebP files in the vault.
  draw?: () => void
  // Writes a link to it instead.
  asLink?: () => void
  // Takes it out of the note.
  remove?: () => void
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
    if (!video) return showError(host, `Image unavailable: ${options.alt}`)
    // The file may well be fine, but not for this browser.
    showError(host, `Video unavailable${hosted ? '' : ' or unsupported by this browser'}: ${options.alt}`)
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
  if (options.file) picture.dataset.file = options.file
  picture.ondblclick = (event) => {
    if ((event.target as Element).closest('button, a')) return
    event.preventDefault()
    event.stopPropagation()
    zoom(image)
  }
  const controls = blockTools(video ? 'video' : 'image', {
    // A video has its button in the middle of the picture.
    primary: video ? [] : [iconButton('Zoom image', 'zoomIn', () => zoom(image))],
    comment: options.comment,
    chat: options.chat && (() => options.chat!()),
    frame:
      options.chat && options.frames
        ? () => void framePicture(picture).then((frame) => frame && options.chat!(frame))
        : undefined,
    draw: options.draw,
    edit: options.edit,
    editing: !!host.closest('.fr-editing'),
  })
  // A small one has more of them in its menu.
  picture.onpointerenter = () => controls.classList.toggle('is-short', picture.clientWidth < 200)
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
