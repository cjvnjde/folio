import type { Frame } from '../../api'
import { drawnSize, keepDrawn } from '../../sync/drawnSizes'
import { action, blockTools, iconButton, showError } from '../parts/blockTools'
import { framePicture } from './framePicture'
import { poster, type HostedVideo } from './hosted'
import { zoom } from './lightbox'
import { firstFrame, frameOf, playButton, stillSize, unload } from './video'

// The size of a picture by the hash of its file or its address, or by its ID while an upload
// has no hash yet. A picture has its final shape before it is there, so the page doesn't
// shift when it arrives.
type Shape = [width: number, height: number]
export const rememberPicture = (key: string, ...size: Shape) => {
  if (key) keepDrawn(key, ...size)
}
// What most pictures are close to, for one that nobody has seen here yet.
const guess: Shape = [480, 320]

/** Loads a picture that is about to take the place of another one, so that it is there at once. */
export async function primePicture(url: string) {
  const image = new Image()
  image.src = url
  await image.decode()
}

export interface ImageOptions {
  alt: string
  width: number
  video?: boolean
  // Another site that plays this video. The address is then not of the picture.
  hosted?: HostedVideo
  /** The ID of its file in the vault. */
  file?: string
  /** Says which picture it is, to remember its size. */
  key?: string
  /** Its size, if the vault knows that. */
  size?: Shape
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

// Holds the place of a picture until its address is known. Without a source, an image would
// show as a broken one.
const blank = ([width, height]: Shape) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`)}`

const TAP_MOVE = 12
const DOUBLE_TAP_MS = 350
const DOUBLE_TAP_DIST = 36

/**
 * Opens an image or gallery on a touch double-tap. Mobile browsers often omit `dblclick`
 * on touch elements, and the first tap selects the picture and reveals its toolbar or resize
 * handles under the finger — so a quick second tap in the same spot opens the lightbox
 * instead of pressing a freshly revealed control.
 */
function doubleTapToZoom(surface: Element, picture: HTMLElement, open: () => void, signal: AbortSignal) {
  let down: { id: number; x: number; y: number; second: boolean } | null = null
  let last: { time: number; x: number; y: number } | null = null
  let suppressUntil = -1
  const opts = { capture: true, signal }

  surface.addEventListener(
    'pointerdown',
    (event) => {
      if (!(event instanceof PointerEvent) || event.pointerType !== 'touch') return
      if (!event.isPrimary || down) {
        down = null
        last = null
        return
      }
      const target = event.target as Element
      const second =
        !!last &&
        event.timeStamp - last.time <= DOUBLE_TAP_MS &&
        Math.hypot(event.clientX - last.x, event.clientY - last.y) <= DOUBLE_TAP_DIST
      if (second) {
        down = { id: event.pointerId, x: event.clientX, y: event.clientY, second: true }
        if (target.closest('button, a, .fr-handles')) {
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }
      if (!picture.contains(target) || target.closest('button, a, .fr-grip, .fr-framing')) {
        last = null
        return
      }
      down = { id: event.pointerId, x: event.clientX, y: event.clientY, second: false }
    },
    opts,
  )
  surface.addEventListener(
    'pointermove',
    (event) => {
      if (!(event instanceof PointerEvent) || !down || event.pointerId !== down.id) return
      if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > TAP_MOVE) {
        down = null
        last = null
      }
    },
    opts,
  )
  surface.addEventListener(
    'pointercancel',
    (event) => {
      if (event instanceof PointerEvent && down?.id === event.pointerId) {
        down = null
        last = null
      }
    },
    opts,
  )
  surface.addEventListener(
    'pointerup',
    (event) => {
      if (!(event instanceof PointerEvent) || !down || event.pointerId !== down.id) return
      const tap = down
      down = null
      if (Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > TAP_MOVE) {
        last = null
        return
      }
      if (tap.second) {
        last = null
        suppressUntil = event.timeStamp + 500
        event.preventDefault()
        event.stopPropagation()
        open()
      } else last = { time: event.timeStamp, x: event.clientX, y: event.clientY }
    },
    opts,
  )
  for (const type of ['click', 'dblclick'] as const)
    surface.addEventListener(
      type,
      (event) => {
        if (event.timeStamp <= suppressUntil) {
          event.preventDefault()
          event.stopPropagation()
        }
      },
      opts,
    )
}

/** Shows a picture. Its place is there at once, also while its address is still on the way. */
export function picture(
  host: HTMLElement,
  url: string | Promise<string>,
  options: ImageOptions,
  signal: AbortSignal,
) {
  const { hosted } = options
  const video = options.video || !!hosted
  const image = options.video ? firstFrame(options.alt) : new Image()
  image.className = 'fr-loading'
  const key = options.key ?? (typeof url === 'string' ? url : '')
  const known = options.size ?? (drawnSize(key) as Shape | undefined) ?? (hosted && [1280, 720])
  const loaded = () => {
    image.classList.remove('fr-loading')
    const size = stillSize(image)
    rememberPicture(key, ...size)
    if (size[0]) shape(size)
    else if (!known) for (const side of ['width', 'height']) image.removeAttribute(side)
  }
  const load = (src: string) => {
    image.addEventListener(options.video ? 'loadedmetadata' : 'load', loaded, { once: true, signal })
    image.src = options.video ? frameOf(src) : src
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
  const shape = ([width, height]: Shape) => {
    // A gallery gives its pictures one height, but doesn't blow small ones up or let wide
    // ones leave the page.
    image.style.setProperty('--tall', ((options.width || width) * height) / width + 'px')
    image.style.setProperty('--ratio', String(width / height))
    image.width = options.width || width
    image.height = Math.round((image.width * height) / width)
  }
  shape(known ?? guess)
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
  const single =
    !!toolbar && host.matches('.fr-body > .fr-embed:only-child, .fr-body > .fr-embed:only-child > .fr-media')
  if (single && frame) {
    toolbar.replaceWith(controls)
    picture.append(image)
  } else picture.append(controls, image)
  doubleTapToZoom(single && frame ? frame : picture, picture, () => zoom(image), signal)
  if (video) picture.append(playButton(() => zoom(image)))
  host.replaceChildren(picture)
  if (typeof url === 'string' && !hosted) return load(url)
  if (image instanceof HTMLImageElement) image.src = blank(known ?? guess)
  Promise.resolve(hosted ? poster(hosted) : url).then(
    (src) => {
      if (!signal.aborted) load(src)
    },
    (error) => {
      if (signal.aborted) return
      if (hosted) image.dispatchEvent(new Event('error'))
      else showError(host, error)
    },
  )
}
