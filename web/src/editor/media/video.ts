import { iconButton } from '../parts/blockTools'
import { icon } from '../parts/icons'

// What a picture in a note shows: an image, the first frame of a video, or the
// image that another site has for one.
export type Still = HTMLImageElement | HTMLVideoElement

export const stillSize = (still: Still): [number, number] => {
  if (still instanceof HTMLVideoElement) return [still.videoWidth, still.videoHeight]
  const [width, height] = still.dataset.size?.split('x').map(Number) ?? []
  return width ? [width, height] : [still.naturalWidth, still.naturalHeight]
}

export const stillLabel = (still: Still) =>
  still instanceof HTMLVideoElement ? (still.getAttribute('aria-label') ?? '') : still.alt

// The picture of a video on another site has the address of that site's player.
export const isVideo = (still: Still) => still instanceof HTMLVideoElement || !!still.dataset.player

export function playButton(click: () => void) {
  const button = iconButton('Play video', 'play', click)
  button.className = 'fr-play'
  return button
}

// The same sign on a thumbnail, which is a button itself.
export function playSign() {
  const sign = document.createElement('span')
  sign.className = 'fr-play'
  sign.append(icon('play'))
  return sign
}

/** Shows the first frame of a video. Its address can come later, see `frameOf`. */
export function firstFrame(label: string, url?: string) {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'metadata'
  video.setAttribute('aria-label', label)
  if (url) video.src = frameOf(url)
  return video
}
// Safari on iOS paints no frame before it is sent to one.
export const frameOf = (url: string) => url.split('#', 1)[0] + '#t=0.001'

// A player has its final size from the start.
function fit(player: HTMLElement, [width, height]: [number, number]) {
  if (!width || !height) return
  player.style.setProperty('--wide', width + 'px')
  player.style.setProperty('--ratio', String(width / height))
}

// The video of a first frame, to watch. It loads once it gets its address, and
// gets its controls from where it is shown.
export function player(still: HTMLVideoElement) {
  const video = document.createElement('video')
  video.playsInline = true
  video.preload = 'metadata'
  video.setAttribute('aria-label', stillLabel(still))
  fit(video, stillSize(still))
  video.onloadedmetadata = () => fit(video, stillSize(video))
  return video
}

// The player of another site, which brings scripts of that site along. It shows
// the picture until the video is played, and again once it is stopped.
export class SitePlayer {
  readonly element = document.createElement('span')
  private readonly button = playButton(() => this.play())
  private readonly frame = document.createElement('iframe')
  constructor(still: HTMLImageElement) {
    const { element, button, frame } = this
    element.className = 'fr-site'
    fit(element, [1280, 720])
    fit(element, stillSize(still))
    const image = new Image()
    image.referrerPolicy = 'no-referrer'
    image.alt = ''
    if (still.src) image.src = still.src
    frame.title = stillLabel(still) || 'Video'
    frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture'
    // YouTube only plays for a page that says where it is.
    frame.referrerPolicy = 'strict-origin-when-cross-origin'
    // It keeps its own origin, so it can't reach this page.
    frame.setAttribute(
      'sandbox',
      'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation',
    )
    frame.src = still.dataset.player!
    element.append(image, button)
  }
  play() {
    if (!this.frame.isConnected) this.button.replaceWith(this.frame)
  }
  stop() {
    this.frame.replaceWith(this.button)
  }
}

// Stop the sound and the download, not only when the element is collected.
export function unload(media: HTMLMediaElement) {
  media.onerror = null
  media.pause()
  media.removeAttribute('src')
  media.load()
}

// The size of a video that isn't on the page yet, or zeros when this browser
// can't tell in time.
export async function videoSize(url: string, wait = 3000) {
  const video = document.createElement('video')
  try {
    await new Promise<unknown>((resolve) => {
      video.onloadedmetadata = video.onerror = resolve
      setTimeout(resolve, wait)
      video.preload = 'metadata'
      video.src = url
    })
    return stillSize(video)
  } finally {
    unload(video)
  }
}

export async function videoFileSize(file: File) {
  const url = URL.createObjectURL(file)
  try {
    return await videoSize(url)
  } finally {
    URL.revokeObjectURL(url)
  }
}
