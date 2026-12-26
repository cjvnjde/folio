import { siteIcon } from '../../api'
import { icon } from './icons'

// Folio has the icons of sites that the assistant cited. It is asked once for each of the others.
const unknown = new Set<string>()

/** The icon of a cited page, or the one for notes and files. */
export function sourceIcon(address: string) {
  const site = /^https?:/i.test(address) && URL.canParse(address) ? new URL(address).hostname : ''
  const sign = icon(site ? 'globe' : 'note')
  if (!site || unknown.has(site)) return sign
  const image = document.createElement('img')
  image.alt = ''
  image.src = siteIcon(site)
  image.onerror = () => {
    unknown.add(site)
    image.replaceWith(sign)
  }
  return image
}
