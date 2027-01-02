import { siteIcon, type Source } from '../../api'
import { icon } from '../../editor/parts/icons'
import { atWords, placeOf, plainQuote } from '../../markdown/quotes'
import { nameFor } from '../../vault/links'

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

/** Makes a label of a link with a title. */
export function labelSource(link: HTMLAnchorElement) {
  const quote = plainQuote(link.title)
  link.removeAttribute('title')
  if (!quote || link.querySelector('img')) return
  const address = link.getAttribute('href') ?? ''
  link.classList.add('source-label')
  link.dataset.quote = quote
  link.dataset.cites = address
  if (web.test(address)) link.href = atWords(address, quote)
  const name = document.createElement('span')
  const instead = nameFor(link.textContent, address)
  if (instead) link.textContent = instead
  name.append(...link.childNodes)
  link.append(icon(web.test(address) ? 'globe' : 'note'), name)
}

const find = (link: HTMLElement, sources?: Source[]) => {
  const { cites, quote } = link.dataset
  const same = sources?.filter((source) => source.url === cites)
  return same?.find((source) => plainQuote(source.quote) === quote) ?? same?.[0]
}

/** Makes the labels of an answer open a PDF at the page or a text file at the line with the words, and gives them the icons of their sites. */
export function connectSources(answer: HTMLElement, sources?: Source[]) {
  for (const link of answer.querySelectorAll<HTMLAnchorElement>('a.source-label')) {
    const source = find(link, sources)
    link.toggleAttribute('data-missing', source?.check === 'missing')
    link.toggleAttribute('data-unsupported', source?.check === 'unsupported')
    if (source?.page) {
      const at = (address: string) => `${address.split('#')[0]}#page=${source.page}`
      if (link.dataset.note) link.dataset.note = at(link.dataset.note)
      if (link.hasAttribute('href')) link.href = at(link.getAttribute('href')!)
    } else if (source?.line) {
      const at = (address: string) => {
        const [base, hash = ''] = address.split('#')
        return !hash || /^line=\d+$/.test(hash) ? `${base}#line=${source.line}` : address
      }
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

export function citedBy(link: HTMLAnchorElement, sources?: Source[]): Cited {
  const { cites = '', quote = '' } = link.dataset
  const source = find(link, sources)
  const check = plainQuote(source?.quote ?? '') === quote ? source?.check : undefined
  const page = source?.page ? String(source.page) : undefined
  const line = source?.line ? String(source.line) : undefined
  if (!URL.canParse(cites) || !web.test(cites)) {
    const place = placeOf(source?.title || cites, page, line)
    return { quote, check, place, opens: /\.pdf(#|$)/i.test(cites) ? 'PDF' : 'note' }
  }
  return {
    quote,
    check,
    place: placeOf(cites, page),
    opens: 'page',
    title: source?.title,
    address: link.href,
    icon: source?.icon ? siteIcon(new URL(cites).hostname) : undefined,
  }
}
