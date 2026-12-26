import { Text } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import { footnoteMarkers, footnoteTexts } from '../../markdown/footnotes'
import { markdownSupport } from '../../markdown/grammar'
import { escape } from '../../markdown/noteSyntax'
import type { TableCells } from '../charts/chartData'
import { readChart } from '../charts/chartSettings'
import { chartTable, tableValues } from '../charts/liveData'
import { applyChanges, type Change } from '../text/textChanges'

// Where a note or an answer shows without the editor, its Markdown is changed first: what the
// editor reads from the whole note, such as the table of a chart, goes into the blocks.

/** Blocks that are drawn in place of their code, by what their fence says then. */
export const special = { view: 'drawn-view', chart: 'drawn-chart', page: 'drawn-page', frame: 'drawn-frame' }

/** What such a fence has: the code, and for a chart also its table, if there is one. */
export interface DrawnBlock {
  source: string
  table?: TableCells | null
}

const parse = (text: string) => markdownSupport.language.parser.parse(text)

// What the code between the fences says. Without an end it is not a block yet.
function fenced(doc: Text, node: SyntaxNode) {
  const close = node.getChildren('CodeMark')[1]
  if (!close) return
  const start = doc.lineAt(node.from).to + 1
  return doc.sliceString(start, Math.max(start, doc.lineAt(close.from).from - 1))
}

function chart(doc: Text, tree: Tree, from: number, source: string): DrawnBlock {
  try {
    const name = chartTable(tree, from, readChart(source).table)
    const cells = tableValues(doc, tree, new Set([name])).get(name)
    return { source, table: cells ? JSON.parse(cells) : null }
  } catch {
    // Its drawing says what is wrong with the settings.
    return { source, table: null }
  }
}

const fence = (name: string, block: DrawnBlock) => `~~~${name}\n${JSON.stringify(block)}\n~~~`

/** Interactive HTML in the Markdown, as a block or as a frame. */
export type WritePage = (source: string, isFrame: boolean) => string
const drawnPage: WritePage = (source, isFrame) => fence(isFrame ? special.frame : special.page, { source })

/**
 * Takes the comments out, and marks what the editor draws at the top level of a note. `page`
 * writes what stands for interactive HTML.
 */
export function withBlocks(text: string, page = drawnPage) {
  if (!/%%|<!--|<iframe|folio-|html-embed/i.test(text)) return text
  const doc = Text.of(text.split('\n'))
  const tree = parse(text)
  const changes: Change[] = []
  tree.iterate({
    enter({ name: type, from, to, node }) {
      const write = (insert: string) => changes.push({ from, to, insert })
      if (/^(?:NoteComment|Comment|CommentBlock)$/.test(type)) write('')
      else if (type === 'FrameBlock') write(page(text.slice(from, to), true))
      else if (type === 'FencedCode') {
        const info = node.getChild('CodeInfo')
        const code = node.parent?.name === 'Document' && info && fenced(doc, node)
        if (!info || typeof code !== 'string') return false
        const kind = text.slice(info.from, info.to).trim()
        if (/^html-embed\b/i.test(kind)) write(page(code, false))
        else if (kind === 'folio-view') write(fence(special.view, { source: code }))
        else if (kind === 'folio-chart') write(fence(special.chart, chart(doc, tree, from, code)))
      } else return
      return false
    },
  })
  return applyChanges(text, changes)
}

/** Makes small numbers of the markers of footnotes. What they lead to goes to the end. */
export function withFootnotes(text: string) {
  if (!text.includes('[^')) return text
  const doc = Text.of(text.split('\n'))
  const tree = parse(text)
  const texts = footnoteTexts(tree, doc)
  const inside = ({ from }: { from: number }) => texts.some((one) => from >= one.from && from <= one.to)
  const markers = footnoteMarkers(tree, doc).filter((one) => !inside(one))
  const body = applyChanges(text, [
    ...markers.map(({ label, from, to }, i) => {
      const next = markers[i - 1]?.to === from
      return { from, to, insert: `<sup>${next ? ', ' : ''}${escape(label)}</sup>` }
    }),
    ...texts.map(({ from, to }) => ({ from, to, insert: '' })),
  ])
  if (!texts.length) return body
  const notes = texts.map(
    ({ label, lines }) =>
      `<dt>${escape(label)}</dt>\n<dd>\n\n${lines.map((line) => line.text).join('\n')}\n\n</dd>`,
  )
  return `${body.trimEnd()}\n\n<footer>\n<dl>\n${notes.join('\n')}\n</dl>\n</footer>\n`
}
