import { Text } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import type { TableCells } from '../editor/charts/chartData'
import { readChart } from '../editor/charts/chartSettings'
import { chartTable, tableValues } from '../editor/charts/liveData'
import { applyChanges, type Change } from '../editor/text/textChanges'
import { footnoteMarkers, footnoteTexts } from '../markdown/footnotes'
import { markdownSupport } from '../markdown/grammar'
import { bodyStart } from '../markdown/properties'

/** Blocks that the editor draws in place of their code, by what their fence says in a PDF. */
export const special = { view: 'pdf-view', chart: 'pdf-chart', name: 'pdf-name' }

/** What such a fence has: the settings, and for a chart also its table, if there is one. */
export interface PrintedBlock {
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

/** What a web page calls itself. */
export function pageName(html: string) {
  const page = new DOMParser().parseFromString(html, 'text/html')
  return page.title.trim() || page.querySelector('h1')?.textContent.trim() || 'Interactive page'
}

// The title of a frame, or that of the page in it.
function frameName(source: string) {
  const frame = new DOMParser().parseFromString(source, 'text/html').querySelector('iframe')
  return frame?.title.trim() || pageName(frame?.srcdoc ?? '')
}

function chart(doc: Text, tree: Tree, from: number, source: string): PrintedBlock {
  try {
    const name = chartTable(tree, from, readChart(source).table)
    const cells = tableValues(doc, tree, new Set([name])).get(name)
    return { source, table: cells ? JSON.parse(cells) : null }
  } catch {
    // Its drawing says what is wrong with the settings.
    return { source, table: null }
  }
}

// Words that neither Markdown nor HTML reads as something else.
const literal = (text: string) =>
  text.replace(/\s+/g, ' ').replace(/[^\p{L}\p{M}\p{N} ]/gu, (char) => `&#${char.codePointAt(0)};`)
const nameOnly = (name: string) => `<span data-fence="${special.name}">${literal(name)}</span>`

// Takes the comments out, and marks what the editor draws at the top level of a note.
function withBlocks(text: string) {
  if (!/%%|<!--|<iframe|folio-|html-embed/i.test(text)) return text
  const doc = Text.of(text.split('\n'))
  const tree = parse(text)
  const changes: Change[] = []
  tree.iterate({
    enter({ name: type, from, to, node }) {
      const write = (insert: string) => changes.push({ from, to, insert })
      if (/^(?:NoteComment|Comment|CommentBlock)$/.test(type)) write('')
      else if (type === 'FrameBlock') write(nameOnly(frameName(text.slice(from, to))))
      else if (type === 'FencedCode') {
        const info = node.getChild('CodeInfo')
        const code = node.parent?.name === 'Document' && info && fenced(doc, node)
        if (!info || typeof code !== 'string') return false
        const kind = text.slice(info.from, info.to).trim()
        const fence = (name: string, block: PrintedBlock) =>
          write(`~~~${name}\n${JSON.stringify(block)}\n~~~`)
        if (/^html-embed\b/i.test(kind)) write(nameOnly(pageName(code)))
        else if (kind === 'folio-view') fence(special.view, { source: code })
        else if (kind === 'folio-chart') fence(special.chart, chart(doc, tree, from, code))
      } else return
      return false
    },
  })
  return applyChanges(text, changes)
}

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')

// Markers become small numbers, and what they lead to goes to the end of the note.
function withFootnotes(text: string) {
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

/**
 * The Markdown of a note as a PDF shows it: without its properties and comments, and with the
 * footnotes at its end.
 */
export function printed(note: string) {
  const lines = note.replace(/\r\n?/g, '\n')
  return withFootnotes(withBlocks(lines.slice(bodyStart(lines))))
}
