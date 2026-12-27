import getVideoId from 'get-video-id'
import { linkedFile, videoPath } from '../../vault/fileTypes'

// A video on YouTube or Vimeo. A note shows its picture, and the site's own
// player loads only once someone plays it. The content security policy in
// internal/server/server.go lists the addresses used here.
export interface HostedVideo {
  // The page of the site's player, which starts to play at once.
  player: string
  // Describes the video as JSON.
  about: string
  // The pictures to try in turn, unless the description has one.
  posters: string[]
  // The shape of the video, where its picture can have another one.
  size?: [number, number]
}

// "90", "90s" or "1h2m3s"
function seconds(time: string | null) {
  const [, h = 0, m = 0, s = 0] = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(time ?? '') ?? []
  return Number(h) * 3600 + Number(m) * 60 + Number(s)
}

export function hostedVideo(target: string): HostedVideo | undefined {
  if (!/^https?:\/\//i.test(target) || !URL.canParse(target)) return
  const url = new URL(target)
  // The library looks for these names anywhere in an address.
  const [, site] =
    /^(?:[\w-]+\.)?(youtube|youtube-nocookie|youtu|vimeo)\.(?:com|be)$/.exec(url.hostname) ?? []
  if (!site) return
  const { id = '' } = getVideoId(url.href)
  const { searchParams: query } = url
  if (site === 'vimeo') {
    if (!/^\d+$/.test(id)) return
    // An unlisted video has a key besides its number.
    const key = query.get('h') ?? new RegExp(`/${id}/([\\da-f]+)/?$`).exec(url.pathname)?.[1] ?? ''
    if (!/^[\da-f]*$/.test(key)) return
    const start = seconds(/^#t=(.+)/.exec(url.hash)?.[1] ?? null)
    const page = `https://vimeo.com/${id}${key && '/' + key}`
    return {
      player: `https://player.vimeo.com/video/${id}?autoplay=1&dnt=1${key && '&h=' + key}${start ? `#t=${start}s` : ''}`,
      about: `https://vimeo.com/api/oembed.json?width=1280&url=${encodeURIComponent(page)}`,
      posters: [],
    }
  }
  if (!/^[\w-]{11}$/.test(id)) return
  const start = seconds(query.get('t') ?? query.get('start'))
  const page = `https://www.youtube.com/watch?v=${id}`
  return {
    player: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&playsinline=1&rel=0${start ? '&start=' + start : ''}`,
    about: `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(page)}`,
    // Every video has the second one, which adds black bars to make it 4:3.
    posters: ['hq720', 'hqdefault'].map((name) => `https://i.ytimg.com/vi/${id}/${name}.jpg`),
    size: [1280, 720],
  }
}

/** Whether a link in a note leads to a video, in the vault or on the web. */
export const isVideoLink = (target: string) => videoPath.test(linkedFile(target)) || !!hostedVideo(target)

interface About {
  title?: string
  thumbnail_url?: string
}

const known = new Map<string, Promise<unknown>>()
// Asks once per visit, or again after a failure.
function once<T>(key: string, ask: () => Promise<T>) {
  let answer = known.get(key) as Promise<T> | undefined
  if (!answer) {
    answer = ask()
    known.set(key, answer)
    answer.catch(() => known.delete(key))
  }
  return answer
}

export function aboutVideo({ about }: HostedVideo) {
  return once(about, async () => {
    const response = await fetch(about, { credentials: 'omit', signal: AbortSignal.timeout(10_000) })
    if (!response.ok) throw new Error('This video is private, deleted or can’t be played on other sites.')
    return (await response.json()) as About
  })
}

export function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    const stop = setTimeout(reject, 10_000)
    image.referrerPolicy = 'no-referrer'
    image.onload = () => {
      clearTimeout(stop)
      resolve(image)
    }
    image.onerror = reject
    image.src = src
  })
}

export function poster(video: HostedVideo) {
  return once(video.player, async () => {
    for (const src of video.posters) {
      // YouTube answers with a small gray picture when it doesn't have one.
      const image = await loadImage(src).catch(() => undefined)
      if (image && image.naturalWidth > 120) return src
    }
    const { thumbnail_url: src } = video.posters.length ? {} : await aboutVideo(video)
    if (!src?.startsWith('https://')) throw new Error('No picture')
    return src
  })
}
