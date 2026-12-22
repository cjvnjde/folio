import { glyph, iconButton } from './blockTools'

// What a picture in a note shows: an image, or the first frame of a video.
export type Still = HTMLImageElement | HTMLVideoElement

export const stillSize = (still: Still): [number, number] =>
  still instanceof HTMLVideoElement
    ? [still.videoWidth, still.videoHeight]
    : [still.naturalWidth, still.naturalHeight]

export const stillLabel = (still: Still) =>
  still instanceof HTMLVideoElement ? (still.getAttribute('aria-label') ?? '') : still.alt

const playPath =
  'M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z'

export function playButton(click: () => void) {
  const button = iconButton('Play video', playPath, click)
  button.className = 'fr-play'
  return button
}

// The same sign on a thumbnail, which is a button itself.
export function playSign() {
  const sign = document.createElement('span')
  sign.className = 'fr-play'
  sign.append(glyph(playPath))
  return sign
}

export function firstFrame(url: string, label: string) {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'metadata'
  video.setAttribute('aria-label', label)
  // Safari on iOS paints no frame before it is sent to one.
  video.src = url.split('#', 1)[0] + '#t=0.001'
  return video
}

// The video of a first frame, to watch. It loads once it is shown.
export function player(still: HTMLVideoElement) {
  const video = document.createElement('video')
  video.controls = true
  video.playsInline = true
  video.preload = 'none'
  video.setAttribute('aria-label', stillLabel(still))
  // It has its final size from the start.
  const fit = ([width, height]: [number, number]) => {
    if (!width || !height) return
    video.style.setProperty('--wide', width + 'px')
    video.style.setProperty('--ratio', String(width / height))
  }
  fit(stillSize(still))
  video.onloadedmetadata = () => fit(stillSize(video))
  video.src = still.src
  return video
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
export async function videoSize(file: File) {
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  try {
    await new Promise<unknown>((resolve) => {
      video.onloadedmetadata = video.onerror = resolve
      setTimeout(resolve, 3000)
      video.preload = 'metadata'
      video.src = url
    })
    return stillSize(video)
  } finally {
    unload(video)
    URL.revokeObjectURL(url)
  }
}
