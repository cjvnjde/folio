import { withoutEscapes } from '../lib/text'

// A link can have the exact words of its page or note in the title. It is a source then.

/** A quote without the marks that the text of a page or note has for bold words. */
export const plainQuote = (text: string) =>
  text
    .replace(/\*+(?=\S)|(?<=\S)\*+/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** The words between the quotation marks of a title in Markdown. */
export const titleWords = (title: string) => plainQuote(withoutEscapes(title.slice(1, -1)))

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' })

/** Whether a title is long enough to be a quote. A short one is often only the name of the page. */
export function isQuote(text: string) {
  let count = 0
  for (const { isWordLike } of segmenter.segment(text)) if (isWordLike && ++count === 3) return true
  return false
}

/** The address of a page that browsers open at these words of it. */
export function atWords(address: string, quote: string) {
  const words = quote
    .split(/…|\.\.\./)
    .map(plainQuote)
    .find(Boolean)
    ?.split(' ')
  if (!words || !/^https?:\/\//i.test(address) || /#:~:|#page=\d+$|\.pdf$/i.test(address)) return address
  const part = (list: string[]) => encodeURIComponent(list.join(' ')).replaceAll('-', '%2D')
  // The page can have other signs or a link in the middle.
  const text = words.length > 10 ? `${part(words.slice(0, 4))},${part(words.slice(-4))}` : part(words)
  return `${address}${address.includes('#') ? '' : '#'}:~:text=${text}`
}

/** A path as people read it. A bare % in one is no code. */
function decoded(path: string) {
  try {
    return decodeURI(path)
  } catch {
    return path
  }
}

/** What people call the place that an address leads to: a site, or the path of a note or file. */
export function placeOf(
  address: string,
  page = /#page=(\d+)$/.exec(address)?.[1],
  line = /#line=(\d+)$/.exec(address)?.[1],
) {
  const site = /^https?:/i.test(address) && URL.canParse(address)
  const place = site
    ? new URL(address).hostname.replace(/^www\./, '')
    : decoded(address.replace(/#(?:page|line)=\d+$/, '')).replace(/\.md(?=#|$)/, '')
  if (page) return `${place}, page ${page}`
  return line ? `${place}, line ${line}` : place
}
