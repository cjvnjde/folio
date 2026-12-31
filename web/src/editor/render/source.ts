import { Text } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import { footnoteMarkers, footnoteTexts } from '../../markdown/footnotes'
import { markdownSupport } from '../../markdown/grammar'
import { anchorOffset, headings } from '../../markdown/headings'
import { escape } from '../../markdown/noteSyntax'
import { bodyStart } from '../../markdown/properties'
import type { ChartTable } from '../charts/chartData'
import { readChart } from '../charts/chartSettings'
import { chartTable, tableInput, tableOfChart, tableValues } from '../charts/liveData'
import { readFence } from '../text/codeFence'
import { applyChanges, type Change, type Span } from '../text/textChanges'

// Where a note or an answer shows without the editor, its Markdown is changed first: what the
// editor reads from the whole note, such as the table of a chart, goes into the blocks.

/** Blocks that are drawn in place of their code, by what their fence says then. */
export const special = { view: 'drawn-view', chart: 'drawn-chart', page: 'drawn-page', frame: 'drawn-frame' }

/**
 * What such a fence has: the code, for a chart also its table, if there is one, and for interactive
 * HTML the number of the table that it reads.
 */
export interface DrawnBlock {
  source: string
  table?: ChartTable
  input?: string
}

/** The block that a fence stands for, or nothing when it is ordinary code. */
export function readBlock(info: string, code: string) {
  const kind = Object.entries(special).find(([, name]) => name === info)?.[0]
  if (!kind) return
  try {
    return { kind: kind as keyof typeof special, ...(JSON.parse(code) as DrawnBlock) }
  } catch {
    return
  }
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
    return { source, table: JSON.parse(tableOfChart(tableValues(doc, tree, new Set([name])), name)) }
  } catch {
    // Its drawing says what is wrong with the settings.
    return { source, table: null }
  }
}

const fence = (name: string, block: DrawnBlock) => `~~~${name}\n${JSON.stringify(block)}\n~~~`

/** Interactive HTML in the Markdown, as a block or as a frame. */
export type WritePage = (source: string, isFrame: boolean, input?: string) => string
const drawnPage: WritePage = (source, isFrame, input) =>
  fence(isFrame ? special.frame : special.page, { source, input })

const isMarked = (text: string) => /%%|<!--|<iframe|folio-|html-embed/i.test(text)

function blockChanges(doc: Text, tree: Tree, part: Span, page: WritePage) {
  const changes: Change[] = []
  tree.iterate({
    ...part,
    enter({ name: type, from, to, node }) {
      const write = (insert: string) => {
        if (from >= part.from && to <= part.to) changes.push({ from, to, insert })
      }
      if (/^(?:NoteComment|Comment|CommentBlock)$/.test(type)) write('')
      else if (type === 'FrameBlock') write(page(doc.sliceString(from, to), true))
      else if (type === 'FencedCode') {
        const info = node.getChild('CodeInfo')
        const code = node.parent?.name === 'Document' && info && fenced(doc, node)
        if (!info || typeof code !== 'string') return false
        const kind = doc.sliceString(info.from, info.to).trim()
        if (/^html-embed\b/i.test(kind))
          write(page(code, false, tableInput(tree, from, readFence(doc, node).table)))
        else if (kind === 'folio-view') write(fence(special.view, { source: code }))
        else if (kind === 'folio-chart') write(fence(special.chart, chart(doc, tree, from, code)))
      } else return
      return false
    },
  })
  return changes
}

/**
 * Takes the comments out, and marks what the editor draws at the top level of a note. `page`
 * writes what stands for interactive HTML.
 */
export function withBlocks(text: string, page = drawnPage) {
  if (!isMarked(text)) return text
  const doc = Text.of(text.split('\n'))
  return applyChanges(text, blockChanges(doc, parse(text), { from: 0, to: text.length }, page))
}

/**
 * The Markdown of a part of a note, with all that it needs from the rest: the tables of its charts,
 * and the addresses of its links.
 */
export function partOf(doc: Text, tree: Tree, part: Span) {
  const { from: start, to: end } = part
  const text = doc.sliceString(start, end)
  const changes = isMarked(text)
    ? blockChanges(doc, tree, part, drawnPage).map(({ from, to, insert }) => ({
        from: from - start,
        to: to - start,
        insert,
      }))
    : []
  const addresses = tree.topNode
    .getChildren('LinkReference')
    .filter(({ from, to }) => to <= start || from >= end)
    .map(({ from, to }) => doc.sliceString(from, to))
  return [withFootnotes(applyChanges(text, changes)), ...addresses].join('\n\n')
}

/**
 * Makes small numbers of the markers of footnotes. What they lead to goes to the end. The renderer
 * worker can tell which of them a part of the note needs if they are `named`.
 */
export function withFootnotes(text: string, named = false) {
  if (!text.includes('[^')) return text
  const doc = Text.of(text.split('\n'))
  const tree = parse(text)
  const texts = footnoteTexts(tree, doc)
  const inside = ({ from }: { from: number }) => texts.some((one) => from >= one.from && from <= one.to)
  const markers = footnoteMarkers(tree, doc).filter((one) => !inside(one))
  const body = applyChanges(text, [
    ...markers.map(({ label, from, to }, i) => {
      const next = markers[i - 1]?.to === from
      const name = named ? ` data-footnote="${escape(label.toLowerCase())}"` : ''
      return { from, to, insert: `<sup${name}>${next ? ', ' : ''}${escape(label)}</sup>` }
    }),
    ...texts.map(({ from, to }) => ({ from, to, insert: '' })),
  ])
  if (!texts.length) return body
  const notes = texts.map(
    ({ label, lines }) =>
      `<dt>${escape(label)}</dt>\n<dd>\n\n${lines.map((line) => line.text).join('\n')}\n\n</dd>`,
  )
  const footer = named ? '<footer data-footnotes>' : '<footer>'
  return `${body.trimEnd()}\n\n${footer}\n<dl>\n${notes.join('\n')}\n</dl>\n</footer>\n`
}

// The anchor of a heading after the text of the note was changed, also the one of the heading.
function anchorIn(before: string, after: string, anchor: string) {
  if (before === after || !anchor || anchor.startsWith('^')) return anchor
  const at = anchorOffset(before, anchor)
  const index = headings(before).findIndex(({ from }) => from === at)
  return headings(after)[index]?.slug ?? anchor
}

/**
 * The Markdown of a whole note for where nobody can edit it: without its properties and comments,
 * and with its footnotes at the end. With the `fragment` of a link comes the one that finds the
 * same part in it.
 */
export function readOnly(note: string, fragment = '', page = drawnPage) {
  const lines = note.replace(/\r\n?/g, '\n')
  const body = lines.slice(bodyStart(lines))
  const source = withFootnotes(withBlocks(body, page), !!fragment)
  return { source, fragment: anchorIn(body, source, fragment) }
}
