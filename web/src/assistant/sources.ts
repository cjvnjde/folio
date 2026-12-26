import type { Source } from '../api'
import { icon } from '../editor/icons'

// An answer cites a page or a note with a link that has its words in the title. It shows as
// a small label, and a card tells what is there.

/** What a label cites, with what the server found out about it. */
export interface Cited {
  quote: string
  /** The site, or the path of a note. */
  place: string
  title?: string
  /** Where the web page is, at the words if the browser finds them. */
  address?: string
  icon?: string
  check?: Source['check']
  opens: 'page' | 'note' | 'PDF'
}

const web = /^https?:\/\//i
/** A quote without the marks that the text of a page or note has for bold words. */
const plain = (text: string) =>
  text
    .replace(/\*+(?=\S)|(?<=\S)\*+/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** Makes a label of a link with a title. */
export function labelSource(link: HTMLAnchorElement) {
  const quote = plain(link.title)
  link.removeAttribute('title')
  if (!quote || link.querySelector('img')) return
  const address = link.getAttribute('href') ?? ''
  link.classList.add('ai-source')
  link.dataset.quote = quote
  link.dataset.cites = address
  if (web.test(address)) link.href = atWords(address, quote)
  const name = document.createElement('span')
  name.append(...link.childNodes)
  link.append(icon(web.test(address) ? 'globe' : 'note'), name)
}

/** The address of a page that browsers open at these words of it. */
export function atWords(address: string, quote: string) {
  const words = quote
    .split(/…|\.\.\./)
    .map(plain)
    .find(Boolean)
    ?.split(' ')
  if (!words || /#:~:|#page=\d+$|\.pdf$/i.test(address)) return address
  const part = (list: string[]) => encodeURIComponent(list.join(' ')).replaceAll('-', '%2D')
  // The page can have other signs or a link in the middle.
  const text = words.length > 10 ? `${part(words.slice(0, 4))},${part(words.slice(-4))}` : part(words)
  return `${address}${address.includes('#') ? '' : '#'}:~:text=${text}`
}

const find = (link: HTMLElement, sources?: Source[]) => {
  const { cites, quote } = link.dataset
  const same = sources?.filter((source) => source.url === cites)
  return same?.find((source) => plain(source.quote) === quote) ?? same?.[0]
}

const siteIcon = (site: string) => `/api/ai/icons/${encodeURIComponent(site)}`

/** Makes the labels of an answer open a PDF at the page with the words, and gives them the icons of their sites. */
export function connectSources(answer: HTMLElement, sources?: Source[]) {
  for (const link of answer.querySelectorAll<HTMLAnchorElement>('a.ai-source')) {
    const source = find(link, sources)
    link.toggleAttribute('data-missing', source?.check === 'missing')
    if (source?.page) {
      const at = (address: string) => `${address.split('#')[0]}#page=${source.page}`
      if (link.dataset.note) link.dataset.note = at(link.dataset.note)
      if (link.hasAttribute('href')) link.href = at(link.getAttribute('href')!)
    }
    const site = URL.canParse(source?.url ?? '') && new URL(source!.url).hostname
    if (!source?.icon || !site || link.querySelector('img')) continue
    const image = document.createElement('img')
    image.alt = ''
    image.src = siteIcon(site)
    image.onerror = () => image.replaceWith(icon('globe'))
    link.querySelector('svg')?.replaceWith(image)
  }
}

/** A path as people read it. A bare % in one is no code. */
function decoded(path: string) {
  try {
    return decodeURI(path)
  } catch {
    return path
  }
}

export function citedBy(link: HTMLAnchorElement, sources?: Source[]): Cited {
  const { cites = '', quote = '' } = link.dataset
  const source = find(link, sources)
  const check = plain(source?.quote ?? '') === quote ? source?.check : undefined
  const page = source?.page ? `, page ${source.page}` : ''
  if (!URL.canParse(cites) || !web.test(cites)) {
    const place = source?.title || decoded(cites).replace(/\.md(?=#|$)/, '')
    return { quote, check, place: place + page, opens: /\.pdf(#|$)/i.test(cites) ? 'PDF' : 'note' }
  }
  const { hostname } = new URL(cites)
  return {
    quote,
    check,
    place: hostname.replace(/^www\./, '') + page,
    opens: 'page',
    title: source?.title,
    address: link.href,
    icon: source?.icon ? siteIcon(hostname) : undefined,
  }
}
