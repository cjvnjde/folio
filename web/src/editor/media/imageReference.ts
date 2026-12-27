import type { Entry } from '../../api'
import { markdownSupport } from '../../markdown/grammar'
import { htmlImages } from '../../markdown/htmlImages'
import { linkUrl } from '../../markdown/nodes'
import { imagePath, linkedFile } from '../../vault/fileTypes'
import { resolve, wikiPath } from '../../vault/links'
import { relative } from '../../vault/paths'
import { isVideoLink } from './hosted'

// Accept only the exact image, never other content in the same passage.
function destination(quote: string) {
  if (quote.trimStart().startsWith('<')) {
    const [tag] = htmlImages(quote)
    if (!tag || quote.slice(0, tag.from).trim() || quote.slice(tag.to).trim()) return
    return { from: tag.start, to: tag.end, target: tag.src, wiki: false, html: true }
  }
  if (!quote.startsWith('![') || quote.length > 8192) return
  const node = markdownSupport.language.parser.parse(quote).topNode.firstChild?.firstChild
  if (!node || node.from !== 0 || node.to !== quote.length) return
  const wiki = node.name === 'WikiEmbed'
  const url = node.name === 'Image' ? linkUrl(node) : undefined
  if (!wiki && !url) return
  const from = url?.from ?? 3
  const to = url?.to ?? (quote.includes('|') ? quote.indexOf('|') : quote.length - 2)
  const target = quote
    .slice(from, to)
    .replace(/^<|>$/g, '')
    .replace(/\\([\\()])/g, '$1')
  return { from, to, target, wiki, html: false }
}

// Don't route a request for an unsupported image through Markdown edits.
// A chat model can suggest styling that would leave the file unchanged.
export function isImageReference(quote: string) {
  const span = destination(quote)
  if (!span || isVideoLink(span.target)) return false
  return imagePath.test(linkedFile(span.target)) || /^https?:\/\//i.test(span.target)
}

export function isVideoReference(quote: string) {
  const span = destination(quote)
  return !!span && isVideoLink(span.target)
}

/** The pictures that Folio can draw on and crop. */
export const editablePicture = /\.(png|jpe?g|webp)$/i

export function imageTarget(quote: string, path: string, entries: Entry[], types = /\.(png|jpe?g)$/i) {
  const span = destination(quote)
  if (!span) return
  const { from, to, target, wiki, html } = span
  const found = resolve(target, wiki, path, entries)
  const entry = found[0]
  if (found.length !== 1 || entry.kind !== 'asset' || !types.test(entry.path)) return
  return {
    entry,
    from,
    to,
    link(newPath: string) {
      const encoded = relative(path, newPath)
      if (!wiki) return html ? encoded.replaceAll("'", '%27') : encoded
      const plain = wikiPath(decodeURIComponent(encoded))
      return plain.startsWith('../') ? plain : './' + plain
    },
    replace(newPath: string) {
      return quote.slice(0, from) + this.link(newPath) + quote.slice(to)
    },
  }
}
