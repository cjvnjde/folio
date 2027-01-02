import { startOf } from '../lib/text'
import { bodyStart } from './properties'
import { markdownSupport } from './grammar'
import { linkUrl } from './nodes'

const hidden =
  /^(?:HeaderMark|EmphasisMark|CodeMark|CodeInfo|StrikethroughMark|UnderlineMark|HighlightMark|TextColorMark|HighlightColorMark|QuoteMark|HorizontalRule|LinkReference|Frontmatter|Footnote|NoteComment|Comment|CommentBlock|FrameBlock|FrameCode)$/

// The words of some Markdown as a page shows them, for a line of preview text.
// Uses the editor's grammar, so code and stray symbols stay as written. What a page hides, but
// holds the query, shows as well: an address in brackets behind its link, and the rest as it is.
export function plainText(source: string, query?: RegExp) {
  let text = '',
    at = 0
  function replace(from: number, to: number, value = '', address?: string) {
    if (from < at) return
    if (query?.test(address ?? source.slice(from, to)) && !query.test(value)) {
      if (address === undefined) return
      if (value || /\S$/.test(text + source.slice(at, from))) value += ' '
      value += `(${address})`
    }
    text += source.slice(at, from) + value
    at = to
  }
  markdownSupport.language.parser.parse(source).iterate({
    enter({ name, from, to, node }) {
      const value = source.slice(from, to)
      if (hidden.test(name)) replace(from, to)
      else if (name === 'LinkTitle') replace(Math.max(at, from - 1), to)
      else if (name === 'Escape') replace(from, from + 1)
      else if (name === 'HTMLTag') replace(from, to, /^<br\b/i.test(value) ? ' ' : '')
      else if (name === 'HTMLBlock') replace(from, to, value.replace(/<!--[\s\S]*?-->|<[^>]*>?/g, ' '))
      else if (name === 'TableDelimiter') replace(from, to, value === '|' ? ' · ' : '')
      else if (name === 'ListMark') {
        const next = node.nextSibling
        if (next?.name === 'Task' || next?.firstChild?.name === 'TaskShorthand') replace(from, to)
        else if (/^[-+*]$/.test(value)) replace(from, to, '•')
      } else if (name === 'TaskMarker' || name === 'TaskShorthand')
        replace(from, to, /x/i.test(value) ? '☑' : '☐')
      else if (name === 'Wiki' || name === 'WikiEmbed') {
        const [target, label] = value.slice(name === 'Wiki' ? 2 : 3, -2).split('|')
        const file = target
          // In a table, the bar in front of the label is escaped.
          .replace(/\\$/, '')
          .split('/')
          .at(-1)!
          .replace(/\.md(?=#|$)/i, '')
        // An embed keeps its size where a link has its label.
        replace(from, to, (name === 'Wiki' && label) || file.replace(/^#\^?/, ''), target)
      } else if (name === 'Link' || name === 'Image') {
        const callout = /^\[!([\w-]+)\]$/.exec(value)
        if (callout) replace(from, to, callout[1][0].toUpperCase() + callout[1].slice(1).toLowerCase())
      } else if (name === 'LinkMark' || name === 'URL' || name === 'LinkLabel') {
        const link = node.parent!,
          url = linkUrl(link)
        // Brackets around ordinary words are not a link.
        if (
          name === 'URL' ? from === url?.from : link.name === 'Autolink' || url || link.getChild('LinkLabel')
        )
          replace(from, to, '', name === 'URL' ? value : undefined)
      } else return
      return at < to
    },
  })
  text += source.slice(at)
  return text
    .split(/\r\n?|\n/)
    .map((line) =>
      line
        .replace(/\s+/g, ' ')
        .replace(/(?: ?· ?){2,}/g, ' · ')
        .replace(/^[ ·]+|[ ·]+$/g, ''),
    )
    .filter(Boolean)
    .join('\n')
}

// Code that a note shows as a view, a diagram or a widget. Nobody wants to read it in a preview.
const drawn = /^(`{3,}|~{3,})[ \t]*(?:folio-view|folio-chart|mermaid|html-embed)\b[^]*?^\1[`~]*[ \t]*$/gim

/** The first words of a note. */
export function excerpt(text: string) {
  const body = text.slice(bodyStart(text)).replace(drawn, '')
  return startOf(plainText(startOf(body, 1400)), 300) || 'Empty note'
}

// One line of text for a piece cut out of a note, which can start or end inside
// a link, a table or between two markers.
export function fragment(source: string, query?: RegExp) {
  const row = /^…[^\n]*\|$/.test(source) ? source.replace(/^…/, '|…') : source
  const link = (_: string, words: string, address = '') =>
    query?.test(address) && !query.test(words) ? `${words} (${address})` : words
  return plainText(
    row
      .replace(/^[^\s()[\]]*[./][^\s()[\]]*\)/, '')
      .replace(/^([^[\]\n]*)\](?:\]|\(([^)\s]*)\)?)/, link)
      // The first of an odd number ends code that began before the piece.
      .replace(/^(…[^`\n]*)`(?=[^`\n]*(?:`[^`\n]*`[^`\n]*)*$)/, '$1')
      .replace(/!?\[([^[\]\n]*)\]\([^)\n]*$/, '$1')
      .replace(/!?\[\[(?:[^[\]\n|]*[/|])?([^[\]\n]*)\]?$/, '$1')
      .replace(/!?\[([^[\]\n]*…)$/, '$1')
      // Rows of a table that lost its header.
      .replace(/^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t:|-]*)?$/gm, '')
      .replace(/^[ \t]*\|.*/gm, (row) => row.replace(/(?<!\\)\|/g, ' · ')),
    query,
  )
    .replace(/(^|\s)(?:\*\*|~~|==)(?=\S)|(?<=\S)(?:\*\*|~~|==)(?=[\s.,;:!?)]|$)|`+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

// Shows the Markdown when only a part of it holds the query that is cut off.
export function snippet(source: string, query?: RegExp) {
  const shows = (text: string) => !!text && (!query?.test(source) || query.test(text))
  const text = [fragment(source), fragment(source, query)].find(shows)
  return text ?? source.replace(/\s+/g, ' ').trim()
}
