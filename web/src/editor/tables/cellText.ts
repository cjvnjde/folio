import { markdownSupport } from '../../markdown/grammar'
import { linkUrl } from '../../markdown/nodes'
import { cellRanges, rowRange } from './tableModel'

/** A place in the text that a cell shows, or in its Markdown while it is being edited. */
export interface CellPoint {
  row: number
  col: number
  text: string
  offset: number
  editing?: boolean
}

const hidden = /^(?:\w+Mark|HTMLTag|Comment|Entity|InlineMath|Image|WikiEmbed)$/
// Inline Markdown can mean something else outside of a table.
const table = '|-|\n|-|\n|'

/** The Markdown of a cell, with a \0 for every character that the cell doesn't show. */
export function shownMarkdown(markdown: string) {
  const shown = Array.from({ length: markdown.length }, (_, i) => markdown[i])
  markdownSupport.language.parser.parse(`${table}${markdown}|`).iterate({
    from: table.length,
    to: table.length + markdown.length,
    enter({ name, node, ...range }) {
      const from = range.from - table.length,
        to = range.to - table.length
      const link = node.parent?.name === 'Link' && node.parent
      if (name === 'Escape') shown[from] = '\0'
      else if (name === 'Wiki') {
        const bar = markdown.lastIndexOf('|', to - 3)
        shown.fill('\0', from, bar > from && bar < to - 3 ? bar + 1 : from + 2)
        shown.fill('\0', to - 2, to)
      } else if (link && /^(?:LinkMark|URL|LinkTitle)$/.test(name)) {
        // Without an address it isn't a link, and shows its brackets.
        const url = linkUrl(link)
        if (url && (name !== 'URL' || range.from === url.from)) shown.fill('\0', from, to)
      } else if (hidden.test(name)) shown.fill('\0', from, to)
    },
  })
  return shown.join('')
}

/** Pairs the characters of a text with their places in the Markdown it comes from. */
export function* cellOffsets(markdown: string, text: string) {
  let cursor = 0
  for (let i = 0; i < text.length; i++) {
    const next = markdown.indexOf(text[i], cursor)
    if (next < 0) continue
    yield { visible: i, raw: next }
    cursor = next + 1
  }
}

/** The place in the Markdown of a cell right before a character of its text, or right after one. */
export function markdownOffset(
  markdown: string,
  { text, offset, editing }: Pick<CellPoint, 'text' | 'offset' | 'editing'>,
  after: boolean,
) {
  // Only a pipe is written in another way than in the input.
  const source = editing ? markdown.replaceAll('\\|', '\0|') : shownMarkdown(markdown)
  let end = 0
  for (const { visible, raw } of cellOffsets(source, text)) {
    if (visible >= offset) return after ? end : raw
    end = raw + 1
  }
  return end
}

/** The place in the Markdown of a table, as `markdownOffset` finds it in a cell. */
export function cellOffset(source: string, point: CellPoint, after: boolean) {
  const line = rowRange(source, point.row)
  const cell = cellRanges(source.slice(line.from, line.to))[point.col]
  if (!cell) return line.to
  const from = line.from + cell.from
  return from + markdownOffset(source.slice(from, line.from + cell.to), point, after)
}

// Map the two visible endpoints independently. The stored quote is one
// contiguous Markdown span, including intervening pipes and the rule row.
export function tableSpan(source: string, first: CellPoint, last: CellPoint) {
  const from = cellOffset(source, first, false),
    to = cellOffset(source, last, true)
  if (from < to) return { from, to }
}
