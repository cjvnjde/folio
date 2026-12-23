import { requestImage } from '../api'
import { videoPath } from '../vault/fileTypes'
import { rememberPicture } from './picture'
import { aboutVideo, hostedVideo, loadImage } from './hosted'
import { linkAddress, webAddress } from './linkEditor'
import { videoSize } from './video'

// A file name, and so the alt text, from the first words of a prompt.
export function pictureName(prompt: string) {
  const words = prompt
    .replace(/[^\p{L}\p{N}\p{M} ,'’-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const name =
    words.length > 60
      ? words
          .slice(0, 61)
          .replace(/\s+\S*$/, '')
          .slice(0, 60)
      : words
  return name.replace(/[ ,'’-]+$/, '') || 'Generated image'
}

export async function generateImage(prompt: string, model: string, signal: AbortSignal, shape = '') {
  const blob = await requestImage({ prompt: prompt.trim() + shape, model }, signal)
  signal.throwIfAborted()
  return new File([blob], `${pictureName(prompt)}.${blob.type.split('/')[1]}`, { type: blob.type })
}

// The Markdown for an image or a video on the web, once it turns out to load.
export async function linkPicture(link: string) {
  const typed = linkAddress(webAddress(link.trim(), () => false))
  if (!/^https?:\/\//i.test(typed) || !URL.canParse(typed))
    throw new Error('Enter a web address, such as https://…')
  const url = new URL(typed)
  if (url.username || url.password) throw new Error('A link with a password in it can’t be used.')
  const hosted = hostedVideo(url.href)
  let label = ''
  if (hosted) label = (await aboutVideo(hosted)).title ?? ''
  else {
    const video = videoPath.test(url.pathname)
    const size = video
      ? await videoSize(url.href, 10_000)
      : await loadImage(url.href).then(
          (image) => [image.naturalWidth, image.naturalHeight] as const,
          () => undefined,
        )
    if (!size || (video && !size[0]))
      throw new Error(
        video ? 'This video can’t be loaded.' : 'This link doesn’t lead to an image or a video.',
      )
    rememberPicture(url.href, ...size)
    label = url.pathname.slice(url.pathname.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '')
    try {
      label = decodeURIComponent(label)
    } catch {
      // Not every address is encoded text.
    }
  }
  label = (label || url.hostname).replace(/\s+/g, ' ').trim()
  return `![${label.replace(/[[\]\\]/g, '\\$&')}](${url.href})`
}
