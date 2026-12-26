import { videoPath } from '../../vault/fileTypes'
import { rememberPicture } from './picture'
import { aboutVideo, hostedVideo, loadImage } from './hosted'
import { linkAddress, webAddress } from '../marks/linkEditor'
import { videoSize } from './video'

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
