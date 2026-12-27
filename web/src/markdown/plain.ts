import { startOf } from '../lib/text'
import { bodyStart } from './properties'
import { markdownSupport } from './grammar'
import { linkUrl } from './nodes'

const hidden =
  /^(?:HeaderMark|EmphasisMark|CodeMark|CodeInfo|StrikethroughMark|UnderlineMark|HighlightMark|QuoteMark|HorizontalRule|LinkReference|Frontmatter|Footnote|NoteComment|Comment|CommentBlock|FrameBlock|FrameCode)$/

// The words of some Markdown as a page shows them, for a line of preview text.
// Uses the editor's grammar, so code and stray symbols stay as written.
export function plainText(source: string) {
  let text = '',
    at = 0
  function replace(from: number, to: number, value = '') {
    if (from < at) return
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
        replace(from, to, (name === 'Wiki' && label) || file.replace(/^#\^?/, ''))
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
          replace(from, to)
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
export function fragment(source: string) {
  return plainText(
    source
      .replace(/^[^\s()[\]]*[./][^\s()[\]]*\)/, '')
      .replace(/^([^[\]\n]*)\](?:\]|\([^)\s]*\)?)/, '$1')
      .replace(/!?\[([^[\]\n]*)\]\([^)\n]*$/, '$1')
      .replace(/!?\[\[(?:[^[\]\n|]*[/|])?([^[\]\n]*)\]?$/, '$1')
      .replace(/!?\[([^[\]\n]*…)$/, '$1')
      // Rows of a table that lost its header.
      .replace(/^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t:|-]*)?$/gm, '')
      .replace(/^[ \t]*\|.*/gm, (row) => row.replace(/(?<!\\)\|/g, ' · ')),
  )
    .replace(/(^|\s)(?:\*\*|~~|==)(?=\S)|(?<=\S)(?:\*\*|~~|==)(?=[\s.,;:!?)]|$)|`+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

// Shows the Markdown when only that holds the query.
export function snippet(source: string, query?: RegExp) {
  const text = fragment(source)
  return !text || (query?.test(source) && !query.test(text)) ? source.replace(/\s+/g, ' ').trim() : text
}
