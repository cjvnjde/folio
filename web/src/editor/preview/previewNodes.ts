import { countColumn } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { blankAt } from '../../markdown/blank'
import { isOwnBlock, linkUrl } from '../../markdown/nodes'
import { inLink } from '../../markdown/noteTags'
import { properties } from '../../markdown/properties'
import { titleWords } from '../../markdown/quotes'
import { followsMarker, startsText } from '../../markdown/footnotes'
import { linkAddress } from '../../markdown/references'
import {
  highlightColorId,
  matchColorSpanOpen,
  matchHighlightMarkOpen,
  textColorId,
} from '../../markdown/textColors'
import { keys } from '../../ui/shortcuts'
import { isDictated } from '../../vault/dictated'
import { linkTarget } from '../../vault/links'
import { keepsBlanks } from '../../vault/noteFolders'
import { BlankWidget } from '../insert/blanks'
import { calloutStyle, readCallout, type Callout } from '../marks/callouts'
import { CodeHeader } from './CodeHeader'
import { drawMark } from '../marks/dictatedMark'
import { isAfter } from '../typing/afterBlock'
import type { Fence } from '../typing/edges'
import { equationAt } from '../equations/equation'
import { longCodeAt, sectionTags } from '../folding/folds'
import { alignmentTags } from '../marks/aligned'
import { readEmbedded } from '../media/gallery'
import { COLUMN } from '../text/lists'
import { namedTable, tableInput } from '../charts/liveData'
import { readFence } from '../text/codeFence'
import type { PreviewRanges } from './previewRanges'
import { PropertyTable } from '../properties/PropertyTable'
import { CalloutIcon, CalloutName, Checkbox, FootnoteNumber, LineBreak, SymbolWidget } from './inlineWidgets'

// How the preview draws each kind of Markdown. A function returns false when what
// is inside its node is not to be drawn as well.
type Draw = (page: PreviewRanges, node: SyntaxNode) => false | void

const BULLETS = ['•', '◦', '▪']
// Selection-only transactions keep the same immutable CodeMirror text.
const headers = new WeakMap<PreviewRanges['doc'], ReturnType<typeof properties>>()

const heading: Draw = (page, node) => {
  const { doc } = page
  const { from, to, name } = node
  // A bare "#" is still being typed, or is just a hash. Keep it plain
  // text until a space makes it a heading the writer can see.
  const marker = node.firstChild
  if (
    name.startsWith('ATX') &&
    marker?.name === 'HeaderMark' &&
    marker.from === from &&
    !doc.sliceString(marker.to, doc.lineAt(from).to)
  ) {
    page.mark(from, to, 'folio-plain')
    return
  }
  page.lines(from, to, `folio-heading folio-h${name.at(-1)}`)
  if (page.active(from, to)) return
  for (const delimiter of node.getChildren('HeaderMark')) {
    let end = delimiter.to
    if (delimiter.from === from && /[ \t]/.test(doc.sliceString(end, end + 1))) ++end
    page.replace(delimiter.from, end, undefined, false, delimiter.from === from ? 'prefix' : undefined)
  }
}

const frontmatter: Draw = (page, { from, to }) => {
  const { doc } = page
  const raw = doc.sliceString(from, to)
  if (!page.active(from, to) && raw.length <= 65536) {
    const data = headers.get(doc) ?? properties(raw)
    headers.set(doc, data)
    if (!data.error) {
      page.replace(from, to, new PropertyTable(raw, data), true, undefined, { part: 'block' })
      page.take(from, to, { widget: true })
      if (page.formatted) page.header = to
      return false
    }
  }
  page.lines(from, to, 'folio-frontmatter')
  return false
}

const codeLines: Draw = (page, { from, to }) => {
  page.lines(from, to, 'folio-code-line')
  return false
}

const fencedCode: Draw = (page, node) => {
  const { doc, state } = page
  const { from, to } = node
  const { main } = state.selection
  const { head, close, tail, language, drawn, table } = readFence(doc, node)
  if (tail && drawn && !page.message) {
    const source = doc.sliceString(head.to + 1, Math.max(head.to + 1, tail.from - 1))
    const input = drawn === 'interactive' ? tableInput(page.tree, from, table) : undefined
    if (!page.render(head.from, to, drawn, source, input)) return false
  }
  // Only the delimiters are widgets. Never replace the code or change
  // its geometry as a pointer selection grows through the block.
  page.lines(from, to, 'folio-code-line')
  for (const mark of node.getChildren('QuoteMark')) quoteMark(page, mark)
  page.line(head.from, 'folio-code-head')
  const empty = head.to >= to || tail?.from === head.to + 1
  const first = empty ? head : doc.line(head.number + 1)
  const fence: Fence = {
    from,
    to,
    // Code in a list item or a quote starts below its fence, not at the margin.
    start: empty ? to : first.from + Math.min(/^[ \t>]*/.exec(first.text)![0].length, from - head.from),
    end: tail ? tail.from - 1 : to,
    empty,
  }
  if (tail) {
    page.take(from, to, fence)
    // Room for the bar in codeTools.ts.
    if (longCodeAt(state, head.from)) page.line(tail.from, 'folio-code-long')
  }
  if (!main.empty || !page.active(from + 1, head.to)) {
    page.replace(from, head.to, new CodeHeader(language), false, undefined, { part: 'head', fence })
  }
  if (!tail) {
    page.line(doc.lineAt(to).from, 'folio-code-tail')
    return false
  }
  if (main.empty && page.active(tail.from, tail.to)) {
    page.line(tail.from, 'folio-code-tail')
    return false
  }
  // Below code that ends the note or touches the next block, the caret has no line of its own.
  const caret = page.formatted && page.caretAt(tail.to, tail.to) ? ' folio-box-caret' : ''
  page.line(tail.from, `folio-code-tail folio-code-${empty ? 'empty' : 'end'}${caret}`)
  page.replace(close.from, tail.to, undefined, false, undefined, { part: 'tail', fence })
  return false
}

const frameCode: Draw = (page, node) => {
  page.lines(node.from, node.to, 'folio-code-line')
  if (!page.active(node.from, node.to))
    for (const mark of node.getChildren('CodeMark')) page.replace(mark.from, mark.to)
  return false
}

const htmlBlock: Draw = (page, node) => {
  const { from, to } = node
  // The tags around a collapsible or aligned block are drawn with the block.
  if (sectionTags(page.state).has(from) || alignmentTags(page.state).has(from)) return false
  const unfinished = /^<iframe\b/i.test(page.doc.lineAt(from).text.trimStart())
  if (unfinished || page.render(from, to, 'html', page.text(node))) page.lines(from, to, 'folio-code-line')
  return false
}

const block =
  (kind: 'table' | 'srcdoc'): Draw =>
  (page, node) => {
    if (page.render(node.from, node.to, kind, page.text(node)))
      page.lines(node.from, node.to, 'folio-code-line')
    return false
  }

// Elements that have lines of their own, and media, which has tools and a size. Everything
// else is a part of the text.
const blockElement =
  /<(?:address|article|aside|audio|blockquote|canvas|caption|center|col|colgroup|dd|details|dialog|div|dl|dt|embed|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|iframe|img|li|main|menu|nav|object|ol|p|picture|pre|section|summary|svg|table|tbody|td|tfoot|th|thead|tr|ul|video)(?![\w-])/i

// An HTML element inside a line, up to its closing tag.
const htmlTag: Draw = (page, node) => {
  const { from, to } = node
  const source = page.text(node)
  const tag = /^<([a-z][\w-]*)\b/i.exec(source)?.[1]?.toLowerCase()
  if (!tag || tag === 'iframe') return false
  const render = (end: number) => {
    const html = page.doc.sliceString(from, end)
    page.render(from, end, blockElement.test(html) ? 'html' : 'inlineHtml', html)
  }
  if (tag === 'br' && page.cell) {
    if (!page.active(from, to)) page.replace(from, to, new LineBreak())
    return false
  }
  if (/^(img|br|hr|wbr)$/.test(tag) || source.endsWith('/>')) {
    render(to)
    return false
  }
  let depth = 1
  for (let next = node.nextSibling; next && next.from - from < 32_768; next = next.nextSibling) {
    if (next.name !== 'HTMLTag') continue
    const token = /^<(\/?)([a-z][\w-]*)\b/i.exec(page.text(next))
    if (token?.[2].toLowerCase() !== tag) continue
    depth += token[1] ? -1 : 1
    if (depth) continue
    render(next.to)
    break
  }
  return false
}

const math: Draw = (page, node) => {
  const equation = equationAt(page.doc, node)
  if (equation) page.render(node.from, node.to, equation.display ? 'math' : 'inlineMath', equation.source)
  return false
}

const wikiEmbed: Draw = (page, node) => {
  page.embed(node.from, node.to, page.text(node), readEmbedded(page.tree, page.doc, node))
  return false
}

const wiki: Draw = (page, node) => {
  const { from, to } = node
  const value = page.text(node).slice(2, -2),
    pipe = value.indexOf('|')
  page.link(from, to, from + 2 + pipe + 1, to - 2, linkTarget(value, true).trim(), true)
  return false
}

const readQuote = (page: PreviewRanges, quote: SyntaxNode) =>
  page.message ? null : readCallout(page.doc, quote)

// The type of a callout, which Markdown reads as a link: "[!NOTE]" at the start
// of a quote.
function calloutOf(page: PreviewRanges, node: SyntaxNode) {
  const quote = node.parent?.parent
  const callout = quote?.name === 'Blockquote' ? readQuote(page, quote) : null
  return callout?.mark.from === node.from ? callout : null
}

// An icon stands for the marker. The name of the type is only shown when there is no
// title, faintly while the caret is there to write one.
function calloutTitle(page: PreviewRanges, { name, mark, title }: Callout) {
  if (!page.live) return
  const icon = new CalloutIcon(name)
  if (page.active(mark.from, title.from)) {
    page.widget(mark.from, icon, -1)
    page.mark(mark.from, title.to, 'callout-label')
    return
  }
  page.replace(mark.from, title.from, icon, false, 'prefix')
  page.mark(title.from, title.to, 'callout-label')
  if (title.from === title.to)
    page.widget(title.to, new CalloutName(name, page.focused(mark.from, title.to)), 1)
}

const link: Draw = (page, node) => {
  const { from, to, name } = node
  const marks = node.getChildren('LinkMark')
  if (marks.length < 2) return false
  const start = marks[0].to,
    end = marks[1].from,
    label = page.doc.sliceString(start, end)
  const callout = name === 'Link' && calloutOf(page, node)
  if (callout) {
    calloutTitle(page, callout)
    return false
  }
  const url = linkUrl(node)
  const target = linkAddress(page.tree, page.doc, node)
  // Brackets around ordinary words.
  if (!target) return name === 'Image' ? false : undefined
  const path = linkTarget(target, false)
  if (name === 'Image') {
    const source = url ? page.text(node) : `![${label}](${target})`
    page.embed(from, to, source, readEmbedded(page.tree, page.doc, node))
    return false
  }
  if (url && !page.message && isDictated(label, path) && !page.active(from, to)) {
    drawMark(page, node, path)
    return false
  }
  const title = node.getChild('LinkTitle')
  page.link(from, to, start, end, path, false, title ? titleWords(page.text(title)) : undefined)
}

const address: Draw = (page, node) => {
  const { from, to, name } = node
  if (name === 'URL' && (node.parent?.name === 'LinkReference' || inLink(node))) return false
  webLink(page, from, to, name === 'Autolink' ? 1 : 0)
  return false
}

// An address in the text, which can have a mark at each end.
function webLink(page: PreviewRanges, from: number, to: number, mark = 0) {
  const raw = page.doc.sliceString(from + mark, to - mark)
  const target = /^www\./i.test(raw) ? `https://${raw}` : /^[^:/]+@/.test(raw) ? `mailto:${raw}` : raw
  page.link(from, to, from + mark, to - mark, target, false)
}

const tag: Draw = (page, node) => {
  const { from, to } = node
  if (!inLink(node))
    page.mark(from, to, 'folio-tag', {
      'data-tag': page.doc.sliceString(from + 1, to),
      ...(page.live ? {} : { title: `${keys('Mod-click')} to show notes with this tag` }),
    })
  return false
}

const blank: Draw = (page, node) => {
  const { from, to } = node
  const { main } = page.state.selection
  const selected = main.from === from && main.to === to
  // The words of a blank in a template, a skill or an automation are ordinary text.
  const kept = (!page.message || page.cell) && keepsBlanks(page.host.props.doc.path)
  if (!kept && page.live && (selected || !page.active(from, to)))
    page.replace(from, to, new BlankWidget(blankAt(page.text(node), 0)![1], selected))
  else page.mark(from, to, 'folio-field')
  return false
}

const linkReference: Draw = (page, { from, to }) => {
  page.lines(from, to, 'folio-reference')
  return false
}

const footnote: Draw = (page, node) => {
  const { doc } = page
  const { from, to } = node
  const label = doc.sliceString(from + 2, to - 1)
  if (startsText(doc, from)) footnoteLabel(page, node)
  else if (page.active(from, to)) page.mark(from, to, 'folio-footnote', { 'data-footnote': label })
  else page.replace(from, to, new FootnoteNumber(label, followsMarker(doc, from)))
  return false
}

// The number in front of what a footnote says, without the colon after it.
function footnoteLabel(page: PreviewRanges, { from, to }: SyntaxNode) {
  page.mark(from, to, 'folio-footnote')
  if (!page.active(from, to + 1)) page.pair(from, from + 2, to - 1, to + 1)
}

const span: Draw = (page, node) => {
  const { from, to, name, firstChild, lastChild } = node
  page.mark(from, to, `folio-${name}`)
  if (!page.active(from, to) && firstChild && lastChild) page.pair(from, firstChild.to, lastChild.from, to)
  if (name === 'InlineCode') return false
}

const coloredSpan: Draw = (page, node) => {
  const { from, to, name, firstChild, lastChild } = node
  if (!firstChild || !lastChild) return
  const open = page.text(firstChild)
  if (name === 'TextColor') {
    const color = matchColorSpanOpen(open)?.color
    if (!color) return
    const id = textColorId(color)
    if (id) page.mark(from, to, `folio-TextColor folio-ink-${id}`)
    else page.mark(from, to, 'folio-TextColor', { style: `color:${color}` })
  } else {
    const color = matchHighlightMarkOpen(open)?.color
    if (!color) return
    const id = highlightColorId(color)
    if (id) page.mark(from, to, `folio-Highlight folio-hl-${id}`)
    else page.mark(from, to, 'folio-Highlight', { style: `background:${color}` })
  }
  if (!page.active(from, to)) page.pair(from, firstChild.to, lastChild.from, to)
}

const escape: Draw = (page, { from, to }) => {
  if (!page.active(from, to)) page.escape(from, to)
}

const rule: Draw = (page, { from, to }) => {
  if (page.active(from, to)) return
  // The browser draws no caret on a line without any text.
  const caret = page.formatted ? page.caretAt(from, to) : null
  const widget = new SymbolWidget(caret ? `rule folio-rule-${caret}` : 'rule', '')
  const top = page.doc.lineAt(from).from === from
  page.replace(from, to, widget, false, undefined, top ? { part: 'rule' } : undefined)
  if (top) page.take(from, to)
}

const comment: Draw = (page, node) => {
  const { from, to, name } = node
  if (page.focused(from, to)) page.mark(from, to, 'folio-comment-source')
  else {
    const id = name === 'CommentBlock' && namedTable(page.doc, node.nextSibling)
    page.replace(from, to, new SymbolWidget('comment', id ? 'Shared table · ' + id : '···'))
  }
  return false
}

const quote: Draw = (page, node) => {
  const { from, to } = node
  const callout = readQuote(page, node)
  if (callout) {
    page.lines(from, to, `folio-callout callout callout-${calloutStyle(callout.name).kind}`)
    page.lines(from, from, 'folio-callout-head')
    const caret = isAfter(page.state, to) && page.caretAt(to, to) ? ' folio-box-caret' : ''
    page.lines(to, to, 'folio-callout-tail' + caret)
    page.take(from, to, { start: callout.title.from })
  } else page.lines(from, to, 'folio-quote')
}

const quoteMark: Draw = (page, { from, to }) => {
  if (!page.active(from, to)) page.prefix(from, to)
}

const listMark: Draw = (page, node) => {
  const { doc } = page
  const { from, to } = node
  const content = node.nextSibling
  const line = doc.lineAt(from)
  const quoted = /^[ \t>]*>[ \t](?=[ \t]+$)/.exec(doc.sliceString(line.from, from))?.[0].length
  if (quoted) page.guardIndent(line.from + quoted, from)
  // A to-do shows its checkbox in place of the bullet.
  const todo = content && (content.name === 'Task' || content.firstChild?.name === 'TaskShorthand')
  if (todo && !page.active(from, content.from) && content.from > to) {
    page.replace(from, content.from, undefined, false, 'prefix', { item: true })
    return
  }
  let start = to + /^[ \t]*/.exec(doc.sliceString(to, line.to))![0].length
  if (start - to > 4) start = to + 1
  // The marker fills the columns up to the item's text, so wrapped and
  // continuation lines align with it.
  const width =
    (countColumn(line.text, 4, start - line.from) - countColumn(line.text, 4, from - line.from)) * COLUMN
  if (!page.active(from, to) && to === from + 1) {
    let depth = 0
    for (let up = node.parent; up; up = up.parent) if (up.name === 'ListItem') depth++
    const bullet = BULLETS[(depth - 1) % BULLETS.length]
    page.replace(from, start, new SymbolWidget('bullet', bullet, width), false, 'prefix', { item: true })
  } else if (page.formatted)
    page.replace(from, start, new SymbolWidget('number', page.text(node), width), false, 'prefix', {
      item: true,
    })
}

const taskMarker: Draw = (page, node) => {
  const { from, to, name } = node
  const { main } = page.state.selection
  const done = /x/i.test(page.text(node))
  if (!page.active(from, to) || (main.empty && main.head === to))
    page.prefix(from, to, new Checkbox(done), { item: true })
  if (done) page.mark(to, name === 'TaskMarker' ? node.parent!.to : page.doc.lineAt(to).to, 'folio-completed')
}

// Source mode shows the text as it is, and only marks what can be opened and the
// blanks of a template.
const inSource: Record<string, Draw> = {
  WikiEmbed: wikiEmbed,
  Wiki: wiki,
  Link: link,
  Image: link,
  URL: address,
  Autolink: address,
  Tag: tag,
  Blank: blank,
}
// Text and its formatting, which is all that a message shows.
const inMessages: Record<string, Draw> = {
  Image: () => false,
  Link: link,
  URL: address,
  Autolink: address,
  Blank: blank,
  ATXHeading1: heading,
  ATXHeading2: heading,
  ATXHeading3: heading,
  ATXHeading4: heading,
  ATXHeading5: heading,
  ATXHeading6: heading,
  SetextHeading1: heading,
  SetextHeading2: heading,
  CodeBlock: codeLines,
  FencedCode: fencedCode,
  StrongEmphasis: span,
  Emphasis: span,
  Strikethrough: span,
  Underline: span,
  InlineCode: span,
  Highlight: span,
  TextColor: coloredSpan,
  HighlightColor: coloredSpan,
  Escape: escape,
  HorizontalRule: rule,
  Blockquote: quote,
  QuoteMark: quoteMark,
  ListMark: listMark,
  TaskShorthand: taskMarker,
  TaskMarker: taskMarker,
}
// What a cell of a table shows. A footnote is only its marker there.
const inCells: Record<string, Draw> = {
  Image: link,
  Link: link,
  URL: address,
  Autolink: address,
  Blank: blank,
  StrongEmphasis: span,
  Emphasis: span,
  Strikethrough: span,
  Underline: span,
  InlineCode: span,
  Highlight: span,
  TextColor: coloredSpan,
  HighlightColor: coloredSpan,
  Escape: escape,
  WikiEmbed: wikiEmbed,
  Wiki: wiki,
  Tag: tag,
  HTMLTag: htmlTag,
  InlineMath: math,
  NoteComment: comment,
  Comment: comment,
}
const inPreview: Record<string, Draw> = {
  ...inMessages,
  ...inSource,
  Frontmatter: frontmatter,
  FrameCode: frameCode,
  Table: block('table'),
  FrameBlock: block('srcdoc'),
  HTMLBlock: htmlBlock,
  HTMLTag: htmlTag,
  InlineMath: math,
  DisplayMath: math,
  LinkReference: linkReference,
  Footnote: footnote,
  NoteComment: comment,
  Comment: comment,
  CommentBlock: comment,
}

export function drawNode(page: PreviewRanges, node: SyntaxNode) {
  if (page.live) return (page.cell ? inCells : page.message ? inMessages : inPreview)[node.name]?.(page, node)
  const draw = inSource[node.name]
  return draw ? draw(page, node) : isOwnBlock(node.name) ? false : undefined
}
