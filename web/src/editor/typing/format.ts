import { isolateHistory } from '@codemirror/commands'
import {
  EditorSelection,
  EditorState,
  findClusterBreak,
  StateEffect,
  StateField,
  Transaction,
  type ChangeSpec,
  type Line,
  type TransactionSpec,
} from '@codemirror/state'
import { Direction, EditorView, keymap, showTooltip, type DecorationSet } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import type { Span } from '../text/textChanges'
import type { Format } from '../types'
import { mediaLine } from '../../markdown/grammar'
import { enclosing, isOwnBlock, isRaw, isTextBlock, linkUrl } from '../../markdown/nodes'
import { calloutAt, calloutTitleAt } from '../marks/callouts'
import { absorbs, pastPrefix, weak } from './edges'
import { sectionTags, titleAt } from '../folding/folds'
import { alignmentTags } from '../marks/aligned'
import type { Alignment } from '../text/alignment'
import { alignFormat, currentAlignment } from './alignFormat'
import {
  activeColorInlineFormats,
  activeColors,
  highlightColorFormat,
  inlineStyleWithColor,
  splitInlineStyle,
  textColorFormat,
  touchesColorOrHighlight,
  type InlineStyleFormat,
} from './colorFormat'
import { belowHeader } from './headerEdges'
import { editLink, linkActions, linkEditor, linkTools } from '../marks/linkEditor'
import { shiftChildren, shiftLines, type Shifts } from './listIndent'
import { markStart } from './listMark'
import { commandKeys } from '../parts/commandKeys'
import { drawnHeader, formatting, inCell, inMessage, type InlineSpan } from '../text/presentation'
import { treeTo } from '../text/syntax'
import { ownMarkup, singleChange } from '../text/transactions'

const blocks = {
  text: '',
  h1: '# ',
  h2: '## ',
  h3: '### ',
  bullet: '- ',
  number: '1. ',
  task: '- [ ] ',
  quote: '> ',
}
const spans = {
  bold: ['StrongEmphasis', '**'],
  italic: ['Emphasis', '*'],
  underline: ['Underline', '<u>', '</u>'],
  strike: ['Strikethrough', '~~'],
  code: ['InlineCode', '`'],
  link: ['Link', '[', '](https://)'],
}
type Style = Exclude<keyof typeof spans, 'link'>
interface Pending {
  styles: Style[]
  // Markdown can't end an emphasis span in whitespace. Keep the gap outside
  // until the next word, then move the closing delimiter past that word.
  resume?: { from: number; to: number }
}
const prepare = StateEffect.define<Pending>()
const pending = StateField.define<Pending | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(prepare)) return effect.value
    return tr.docChanged || tr.selection ? null : value
  },
})

// Whether text typed next gets the styles chosen with an empty selection.
export function stylePending(state: EditorState) {
  return !!state.field(pending, false)?.styles.length
}

// What marks the kind of block that a line is.
interface Prefix {
  // Task, number, bullet, or the bare marker of a heading or quote ('#', '>'), '' for text.
  existing: string
  // The marker as it is written, and where it starts in the line.
  written: string
  at: number
}

const quoteMark = /^>[ \t]*(\[![\w-]+\][ \t]*)?/
const blockMark =
  /^(?:#{1,6}[ \t]+|(?:(?:[-+*]|\d+[.)])[ \t]+)?\[[ xX]?\](?:[ \t]+|$)|(?:[-+*]|\d+[.)])[ \t]+)/

// In a quote, the marker behind its own, if there is one. Or the outermost quote.
function linePrefix(text: string, outermost = false): Prefix {
  let at = /^[ \t]*/.exec(text)![0].length
  let quote: Prefix | null = null
  for (let mark = quoteMark.exec(text.slice(at)); mark; mark = quoteMark.exec(text.slice(at))) {
    quote = { existing: '>', written: mark[0], at }
    if (outermost || mark[1]) return quote
    at += mark[0].length
  }
  const written = blockMark.exec(text.slice(at))?.[0]
  if (!written) return quote ?? { existing: '', written: '', at }
  const current = written.trimEnd()
  const existing = /\[[ xX]?\]$/.test(current)
    ? 'task'
    : /^\d+[.)]$/.test(current)
      ? 'number'
      : /^[-+*]$/.test(current)
        ? 'bullet'
        : current
  return { existing, written, at }
}

// A selected line, with the block with a syntax of its own that it is a part of, or the line of
// "===" or "---" below that makes a heading of it.
interface Row {
  line: Line
  block: SyntaxNode | null
  underline?: Line
}

const isUnderlined = (name: string) => name.startsWith('SetextHeading')

// The prefix of a selected line, where an underlined heading counts as one with "#".
function rowPrefix({ line, underline }: Row, outermost = false): Prefix {
  const prefix = linePrefix(line.text, outermost)
  const { existing, written, at } = prefix
  if (!underline || (existing && (outermost || existing !== '>'))) return prefix
  return {
    existing: underline.text.trimEnd().endsWith('=') ? '#' : '##',
    written: '',
    at: at + written.length,
  }
}

const hasOwnLines = (name: string) => isOwnBlock(name) || name === 'Frontmatter' || name === 'HorizontalRule'

// The selected lines that can change what they are. A marker inside code, a table or the
// tags of a collapsible block would break them. Only a quote can hold such a block, and
// only all of it. Blank lines between others are no blocks of their own.
function selectedLines(state: EditorState, quotes = false) {
  const { doc, selection } = state
  const { main } = selection
  // What a caret in the hidden properties adds goes below them, see headerEdges.ts.
  const below = belowHeader(state)
  const { from, to } = below === null ? main : { from: below, to: below }
  const first = doc.lineAt(from),
    last = doc.lineAt(Math.max(from, to - 1))
  const tree = treeTo(state, doc.line(Math.min(last.number + 1, doc.lines)).to)
  const quotable = ({ name, from, to }: SyntaxNode) =>
    quotes &&
    name !== 'Frontmatter' &&
    !sectionTags(state).has(from) &&
    !alignmentTags(state).has(from) &&
    first.from <= from &&
    to <= last.to
  // The note can end with them.
  const ends = ({ name }: SyntaxNode) => main.empty && name === 'Frontmatter' && state.facet(drawnHeader) > 0
  const all: Row[] = []
  for (let { number } = first; number <= last.number; number++) {
    const line = doc.line(number)
    const end = line.from + line.text.trimEnd().length
    const node = tree.resolveInner(end, -1)
    // All of an underlined heading changes at once.
    const heading = enclosing(node, isUnderlined)
    if (heading) {
      const underline = doc.lineAt(heading.to)
      for (let n = doc.lineAt(heading.from).number; n < underline.number; n++)
        all.push({ line: doc.line(n), block: null, underline })
      ;({ number } = underline)
      continue
    }
    const block = enclosing(node, hasOwnLines)
    if (!block || ends(block)) all.push({ line, block: null })
    else if (quotable(block)) all.push({ line, block })
  }
  const text = all.filter(({ line }) => /\S/.test(line.text))
  return { all, text: text.length ? text : all }
}

const alignments = {
  alignLeft: 'left',
  alignCenter: 'center',
  alignRight: 'right',
} satisfies Record<string, Alignment>
export type AlignFormat = keyof typeof alignments
export type TextBlock = keyof typeof blocks
export const isAlignFormat = (kind: Format): kind is AlignFormat => kind in alignments
export const isBlockType = (kind: Format): kind is TextBlock => kind in blocks
export { activeColors, currentAlignment, highlightColorFormat, textColorFormat }
const kinds = Object.entries(blocks) as [TextBlock, string][]

// The block type the selected lines share, or null when they differ or use
// a type the text menu doesn't offer, such as a fourth level heading.
export function currentBlock(state: EditorState): TextBlock | null {
  let found: TextBlock | null = null
  for (const row of selectedLines(state).text) {
    const { existing } = rowPrefix(row)
    const kind = kinds.find(([kind, marker]) => existing === kind || existing === marker.trimEnd())?.[0]
    if (!kind || (found && kind !== found)) return null
    found = kind
  }
  return found
}

// The prefix of a line in a block with a syntax of its own: a quote around it, or nothing.
// The spaces at its start can be part of the code.
function ownPrefix({ doc }: EditorState, text: string, block: SyntaxNode): Prefix {
  const [, indent, quote] = /^([ \t]*)(>[ \t]?)?/.exec(text)!
  if (quote && enclosing(block, (name) => name === 'Blockquote'))
    return { existing: '>', written: quote, at: indent.length }
  const column = block.from - doc.lineAt(block.from).from
  return { existing: '', written: '', at: Math.min(column, indent.length) }
}

function blockFormat(state: EditorState, kind: TextBlock): TransactionSpec {
  const { doc } = state
  const { all, text } = selectedLines(state, kind === 'quote' || kind === 'text')
  const own = new Set(text)
  const edits = []
  // Lists and headings are made inside of a callout. Text and quotes leave it.
  const inside = kind !== 'quote' && kind !== 'text'
  let toggle = kind !== 'text'
  // How many numbers there are so far, by the column they are in.
  const counts: number[] = []
  // A blank line would end a quote.
  for (const row of kind === 'quote' ? all : text) {
    const { line, block } = row
    // The title of a callout is no text block of its own.
    if ((all.length === 1 ? state.facet(formatting) : inside) && calloutTitleAt(state, line.to)) continue
    let { existing, written, at } = block
      ? ownPrefix(state, line.text, block)
      : rowPrefix(row, kind === 'quote')
    const same = existing === kind || existing === blocks[kind].trimEnd()
    if (own.has(row) && !same) toggle = false
    const callout = existing === '>' && calloutAt(state, line.to)
    if (callout && inside) {
      at += written.length
      existing = written = ''
    }
    counts.length = at + 1
    counts[at] = (counts[at] ?? 0) + 1
    const isQuote = kind === 'quote' && existing === '>'
    const insert = isQuote ? written : kind === 'number' ? `${counts[at]}. ` : blocks[kind]
    // The mark of an underlined heading is the line below it.
    const replaced = existing.startsWith('#') && !written
    const underline = replaced || (!isQuote && /^[#>]/.test(blocks[kind])) ? row.underline : undefined
    edits.push({ line, at, written, insert, joins: !callout, underline, same })
    if (isQuote && row.underline?.number === line.number + 1) {
      const { at, written } = linePrefix(row.underline.text, true)
      edits.push({ line: row.underline, at, written, insert: written, joins: false, same })
    }
  }
  if (toggle) for (const edit of edits) edit.insert = ''
  const changed = new Set(edits.map(({ line }) => line.number))
  const shifts: Shifts = new Map()
  const changes: { from: number; to?: number; insert: string }[] = []
  for (const { line, at, written, insert, joins, underline, same } of edits) {
    if (underline ? same && !toggle : written === insert) continue
    const from = line.from + at
    shiftChildren(state, from, insert, shifts)
    const prefix = line.text.slice(0, at)
    const gap = prefix.trimEnd() + state.lineBreak
    const beside = (n: number) => (!insert && n > 0 && n <= doc.lines && !changed.has(n) ? doc.line(n) : null)
    // Below an item or a quote that stays, text would go on with that.
    const above = joins && beside(line.number - 1)
    if (above && absorbs(state, above) && !calloutTitleAt(state, above.to))
      changes.push({ from: line.from, insert: gap })
    changes.push({ from, to: from + written.length, insert })
    if (underline?.number === line.number + 1) changes.push({ from: line.to, to: underline.to, insert: '' })
    const below = beside((underline ?? line).number + 1)
    if (below?.text.startsWith(prefix) && weak.test(below.text.slice(at)))
      changes.push({ from: below.from, insert: gap })
  }
  const set = state.changes([...shiftLines(state, shifts), ...changes])
  return { changes: set, selection: state.selection.map(set, 1) }
}

// The selected text without the markup that Live Preview hides at its edges.
function selectedText(state: EditorState) {
  const live = state.facet(formatting)
  let { from, to } = state.selection.main
  if (live && from !== to) {
    // A selection dragged from the left edge of a heading or task can
    // include the concealed prefix. Apply the style to its content only.
    for (
      let next = edge(live.hidden, from, true);
      next?.guard === 'prefix' && next.to <= to;
      next = edge(live.hidden, from, true)
    )
      from = next.to
    // If the browser included just one invisible delimiter (or an adjacent span's
    // closing/opening mark at the selection edge), keep it outside the selection
    // rather than creating crossed or mis-scoped spans.
    for (
      let next = edge(live.hidden, from, true);
      next &&
      next.guard !== 'prefix' &&
      next.to <= to &&
      ((next.guard.from === from && to <= next.guard.end) || next.guard.end === from);
      next = edge(live.hidden, from, true)
    )
      from = next.to
    for (
      let prev = edge(live.hidden, to, false);
      from < to &&
      prev &&
      prev.guard !== 'prefix' &&
      prev.from >= from &&
      ((prev.guard.to === to && from >= prev.guard.start) || prev.guard.start === to);
      prev = edge(live.hidden, to, false)
    )
      to = prev.from
  }
  return { from, to }
}

// What comes before the text of a block: the marker of a heading or a to-do, the type of a
// callout or the number of a footnote.
const marker = /^(?:#{1,6}[ \t]+|\[(?:[ xX]?|![\w-]+)\](?:[ \t]+|$)|\[\^[^\s[\]]+\]:[ \t]*)/

// Marks can't cross each other, as in "**a [b** c](d)", or start inside a wiki link or
// code. A text that reaches into something like that takes in all of it.
function whole(block: SyntaxNode, own: string, { from, to }: Span): Span {
  for (let node = block.childAfter(from); node && node.from < to; node = node.nextSibling) {
    if (from <= node.from && node.to <= to) continue
    const { name, firstChild, lastChild } = node
    const marked = firstChild && lastChild && (name === own || !isRaw(name))
    if (marked && firstChild.to <= from && to <= lastChild.from) return whole(node, own, { from, to })
    from = Math.min(from, node.from)
    to = Math.max(to, node.to)
  }
  return { from, to }
}

// The selected text of each block, without the space around it. Styles and links end
// with their block, so each block gets its own.
function selectedTexts(state: EditorState, kind: keyof typeof spans = 'code'): Span[] {
  const { from, to } = selectedText(state)
  const texts: Span[] = []
  const add = (block: SyntaxNode | null, from: number, to: number) => {
    const text = state.sliceDoc(from, to)
    // A selected line break in a quote has the marks of the next line behind it.
    const start = /^(?:[^\S\n]*\n[\s>]*)?\s*/.exec(text)![0].length
    const end = /\s*(?:\n[\s>]*)?$/.exec(text)!.index
    if (start >= end) return
    const trimmed = { from: from + start, to: from + end }
    texts.push(block ? whole(block, spans[kind][0], trimmed) : trimmed)
  }
  let blocks = 0
  treeTo(state, to).iterate({
    from,
    to,
    enter({ node }) {
      if (!isTextBlock(node.name)) return
      const text = state.sliceDoc(node.from, node.to)
      const { lastChild } = node
      // The line below a heading, or the "#" after it.
      const end = lastChild?.name === 'HeaderMark' && lastChild.from > node.from ? lastChild.from : node.to
      blocks++
      if (!mediaLine.test(text))
        add(node, Math.max(from, node.from + (marker.exec(text)?.[0].length ?? 0)), Math.min(to, end))
      return false
    },
  })
  if (blocks) return texts
  // Text in one cell of a table, or some of the text of code. Around a whole block, or over the
  // lines of a table, marks would only break it.
  add(null, from, to)
  return texts.flatMap(({ from, to }) => {
    const node = treeTo(state, to).resolveInner(from, 1)
    const cell = enclosing(node, (name) => name === 'TableCell')
    if (cell && to <= cell.to) return whole(cell, spans[kind][0], { from, to })
    const block = enclosing(node, hasOwnLines)
    const inside =
      !block || (block.from < from && to < block.to && !/^(?:Table|Frontmatter)$/.test(block.name))
    return inside ? { from, to } : []
  })
}

function stylesOf(state: EditorState, { from, to }: Span) {
  const live = state.facet(formatting)
  const found = new Set<string>()
  if (live?.links.some((l) => l.from <= from && to <= l.to)) found.add('Link')
  for (let node: SyntaxNode | null = treeTo(state, to).resolve(from, 1); node; node = node.parent) {
    const { name, firstChild, lastChild } = node
    if (
      firstChild &&
      lastChild &&
      (live || from <= firstChild.to) &&
      to <= node.to &&
      (live || lastChild.from <= to)
    )
      found.add(name)
  }
  return found
}

const isInlineStyleFormat = (kind: keyof typeof spans): kind is InlineStyleFormat =>
  kind === 'bold' || kind === 'italic' || kind === 'underline' || kind === 'strike'

// The styles a button would take off the selected text again.
export function activeFormats(state: EditorState): Format[] {
  const found = selectedTexts(state).map((text) => stylesOf(state, text))
  if (!found.length) return []
  const colorInline = touchesColorOrHighlight(state) ? activeColorInlineFormats(state) : null
  return (Object.keys(spans) as (keyof typeof spans)[]).filter((kind) =>
    colorInline && isInlineStyleFormat(kind)
      ? colorInline.has(kind)
      : found.every((names) => names.has(spans[kind][0])),
  )
}

function inlineFormat(state: EditorState, kind: keyof typeof spans): TransactionSpec {
  const live = state.facet(formatting)
  const { main } = state.selection
  // The title of a collapsible block is HTML, which has no Markdown styles.
  if (titleAt(state, main.from) || titleAt(state, main.to)) return {}
  if (!main.empty && isInlineStyleFormat(kind) && touchesColorOrHighlight(state))
    return inlineStyleWithColor(state, kind)
  const texts = selectedTexts(state, kind)
  if (live && !texts.length && !main.empty) return {}
  if (kind === 'link' && live) return { effects: editLink.of(linkTools(state, live, texts)) }
  if (texts.length < 2) return textFormat(state, kind, texts[0] ?? selectedText(state))
  const without = texts.filter((text) => !stylesOf(state, text).has(spans[kind][0]))
  const changes = state.changes(
    (without.length ? without : texts).map((text) => textFormat(state, kind, text).changes ?? []),
  )
  const [{ from }] = texts,
    { to } = texts.at(-1)!
  return { changes, selection: EditorSelection.single(changes.mapPos(from, 1), changes.mapPos(to, -1)) }
}

function textFormat(state: EditorState, kind: keyof typeof spans, { from, to }: Span): TransactionSpec {
  const { doc } = state,
    live = state.facet(formatting)
  let [name, left, right = left] = spans[kind]
  const text = doc.sliceString(from, to)
  // Look at syntax, not adjacent asterisks: italic inside bold is not already italic.
  for (let node = treeTo(state, to).resolve(from, 1); ;) {
    if (node.name === name && node.firstChild && node.lastChild) {
      const a = node.firstChild.to,
        b = node.lastChild.from
      if (live && from < to) {
        // Nested markup at either edge belongs to the selection when all
        // of its visible text was selected.
        while (from > a && to < b) {
          const opening = edge(live.hidden, from, false)?.guard
          if (!opening || opening === 'prefix' || opening.start !== from || opening.end !== to) break
          from = opening.from
          to = opening.to
        }
      }
      if (kind === 'link' && to <= node.to) {
        const url = linkUrl(node)
        if (url) return { selection: EditorSelection.single(url.from, url.to) }
      } else if (from === to && live && a <= from && from <= b) {
        if (from === b) return { selection: { anchor: node.to } }
        return {
          changes: [
            { from: node.from, to: a },
            { from: b, to: node.to },
          ],
          selection: { anchor: from - (a - node.from) },
        }
      } else if (node.from <= from && from <= a && b <= to && to <= node.to) {
        return {
          changes: [
            { from: node.from, to: a },
            { from: b, to: node.to },
          ],
          selection: EditorSelection.single(node.from, node.from + b - a),
        }
      } else if (live && a <= from && to <= b) {
        const splitKey =
          kind === 'bold'
            ? 'strong'
            : kind === 'italic'
              ? 'emphasis'
              : kind === 'underline'
                ? 'underline'
                : kind === 'strike'
                  ? 'strike'
                  : null
        const nested = splitKey && splitInlineStyle(state, node, splitKey, from, to)
        if (nested) return nested
        // Split a run around the selected words, keeping separating spaces
        // outside the delimiters so the remaining spans still parse.
        const before = doc.sliceString(a, from),
          after = doc.sliceString(to, b)
        const open = doc.sliceString(node.from, a),
          close = doc.sliceString(b, node.to)
        const start = before.trimEnd().length,
          end = after.trimStart().length
        const changes = state.changes([
          start ? { from: a + start, insert: close } : { from: node.from, to: a },
          end ? { from: b - end, insert: open } : { from: b, to: node.to },
        ])
        return { changes, selection: EditorSelection.single(changes.mapPos(from, 1), changes.mapPos(to, -1)) }
      }
    }
    if (!node.parent) break
    node = node.parent
  }
  if (live && from === to && kind !== 'link') {
    const styles = state.field(pending)?.styles ?? []
    return {
      effects: prepare.of({
        styles: styles.includes(kind) ? styles.filter((s) => s !== kind) : [...styles, kind],
      }),
    }
  }
  if (kind === 'code' && text.includes('`')) {
    let width = 1
    for (const run of text.matchAll(/`+/g)) width = Math.max(width, run[0].length + 1)
    const delimiter = '`'.repeat(width)
    left = delimiter + ' '
    right = ' ' + delimiter
  }
  const start = from + left.length,
    end = to + left.length
  if (from === to || kind === 'link')
    return {
      changes: [
        { from, insert: left },
        { from: to, insert: right },
      ],
      selection:
        from === to
          ? EditorSelection.single(start, end)
          : EditorSelection.single(end + 2, end + right.length - 1),
    }
  // A part right beside the text, or in the middle of a word of it, becomes one with it when it
  // has the same format. Markdown can't read the marks in "**a****b**" or "**x**a**b**".
  const changes: ChangeSpec[] = []
  const isLetter = (at: number) => /[\p{L}\p{N}]/u.test(doc.sliceString(at, at + 1))
  let first = left,
    last = right
  treeTo(state, to).iterate({
    from,
    to,
    enter({ node }) {
      const { firstChild, lastChild } = node
      if (node.name !== name || !firstChild || !lastChild) return
      const opening = { from: node.from, to: firstChild.to },
        closing = { from: lastChild.from, to: node.to }
      if (doc.sliceString(opening.from, opening.to) !== left) return
      if (node.to === from) {
        changes.push(closing)
        first = ''
      } else if (node.from === to) {
        changes.push(opening)
        last = ''
      } else if ((from < node.from && isLetter(node.from - 1)) || (node.to < to && isLetter(node.to)))
        changes.push(opening, closing)
    },
  })
  const set = state.changes([{ from, insert: first }, ...changes, { from: to, insert: last }])
  return { changes: set, selection: EditorSelection.single(set.mapPos(from, 1), set.mapPos(to, -1)) }
}

export function formatSelection(state: EditorState, kind: Format): TransactionSpec {
  const edit = isAlignFormat(kind)
    ? state.facet(inMessage) || state.facet(inCell)
      ? {}
      : alignFormat(state, alignments[kind])
    : isBlockType(kind)
      ? blockFormat(state, kind)
      : kind === 'highlight'
        ? highlightColorFormat(state, 'yellow')
        : inlineFormat(state, kind)
  return {
    ...edit,
    annotations: isolateHistory.of('full'),
    userEvent: 'input.format',
    scrollIntoView: true,
  }
}

export function formatColor(spec: TransactionSpec): TransactionSpec {
  return {
    ...spec,
    annotations: isolateHistory.of('full'),
    userEvent: 'input.format',
    scrollIntoView: true,
  }
}

interface Edge {
  from: number
  to: number
  guard: InlineSpan | 'prefix'
}

function edge(hidden: DecorationSet, pos: number, forward: boolean) {
  let result: Edge | undefined
  hidden.between(pos, pos, (from, to, value) => {
    if (value.spec.guard && (forward ? from : to) === pos) result = { from, to, guard: value.spec.guard }
  })
  return result
}

// The formats whose text ends, or starts, right at pos, from the inside out.
function atEdge(hidden: DecorationSet, pos: number, forward: boolean) {
  const found: InlineSpan[] = []
  for (;;) {
    const guard = edge(hidden, pos, forward)?.guard
    if (!guard || guard === 'prefix' || guard[forward ? 'end' : 'start'] !== pos) return found
    found.push(guard)
    pos = forward ? guard.to : guard.from
  }
}

// Where text goes to be outside of them.
export const outside = (hidden: DecorationSet, pos: number, forward: boolean) =>
  atEdge(hidden, pos, forward).at(-1)?.[forward ? 'to' : 'from'] ?? pos

// The formats that start right behind pos, or end right before it, from the outside in.
function touching(hidden: DecorationSet, pos: number, forward: boolean) {
  const found: InlineSpan[] = []
  for (;;) {
    const guard = edge(hidden, pos, forward)?.guard
    if (!guard || guard === 'prefix' || guard[forward ? 'from' : 'to'] !== pos) return found
    found.push(guard)
    pos = forward ? guard.start : guard.end
  }
}

// How many formats go on where two parts meet, as in "**a****b**". Markdown reads the marks
// between them as text, so they have to go. Both lists of marks start where the parts meet.
function joined(closing: string[], opening: string[]) {
  let count = 0
  while (count < closing.length && closing[count] === opening[count]) count++
  return count
}

// The formats around pos, from the inside out. With atEnd also those that end there.
function formatsAround(state: EditorState, hidden: DecorationSet, pos: number, atEnd = false) {
  const found = new Map<number, InlineSpan>()
  for (let node: SyntaxNode | null = treeTo(state, pos).resolveInner(pos); node; node = node.parent) {
    const guard = edge(hidden, node.from, true)?.guard
    if (guard && guard !== 'prefix' && guard.start < pos && (pos < guard.end || (atEnd && pos === guard.end)))
      found.set(guard.from, guard)
  }
  return [...found.values()]
}

// What comes before the text of a line that is added: the marks of quotes and its own marker.
function splitLine(line: string) {
  const quotes = /^[ \t>]*/.exec(line)![0]
  const at = quotes.length + (blockMark.exec(line.slice(quotes.length))?.[0].length ?? 0)
  return { prefix: line.slice(0, at), text: line.slice(at) }
}
// Text without a syntax of its own, which can get the marks of a format.
const isPlain = (text: string) => /[\p{L}\p{N}]/u.test(text) && !/[*_~`=$<|[\]\\]/.test(text)

// A line break at the edge of a format starts the new line outside it. In the middle it
// ends the format and starts it again: the lines can be blocks of their own, and
// no format goes on from one block to the next. Pasted text that follows the break is
// in the format too, if all of it is plain.
function lineBreak(state: EditorState, hidden: DecorationSet, insert: string) {
  const { doc } = state,
    { head } = state.selection.main
  const lines = insert.split('\n').slice(1).map(splitLine)
  const styled = lines.every(({ text }) => !text.trim() || isPlain(text))
  const last = lines.pop()!
  const goesOn = styled && !!last.text.trim()
  const end = goesOn ? head : outside(hidden, head, true)
  const pos = end === head ? outside(hidden, head, false) : end
  const around = formatsAround(state, hidden, pos, goesOn)
  if (pos === head && !around.length) return null
  // Marks beside a space would no longer be marks.
  let from = pos,
    to = pos
  while (around.length && /[ \t]/.test(doc.sliceString(from - 1, from))) from--
  while (!goesOn && /[ \t]/.test(doc.sliceString(to, to + 1))) to++
  const close = around.map((span) => doc.sliceString(span.end, span.to)).join('')
  const open = around
    .map((span) => doc.sliceString(span.from, span.start))
    .reverse()
    .join('')
  const between = lines.map(({ prefix, text }) => {
    const body = text.trimEnd()
    return prefix + (styled && body ? open + body + close + text.slice(body.length) : text)
  })
  // An empty line starts in the format. Text with a syntax of its own goes before it.
  const [own, after] = goesOn
    ? [open + last.text, '']
    : last.text
      ? [last.text, doc.sliceString(pos, to) + open]
      : [open, '']
  const added = close + ['', ...between, last.prefix + own].join('\n')
  return { change: { from, to, insert: added + after }, anchor: from + added.length }
}

// Enter in formatted text. A list can change more than the place of the caret, such as the
// numbers below it.
function breakLine(tr: Transaction, hidden: DecorationSet): TransactionSpec | null {
  const { head } = tr.startState.selection.main
  let anchor = -1
  const changes: ChangeSpec[] = []
  tr.changes.iterChanges((a, b, _c, _d, text) => {
    const insert = text.toString()
    const broken =
      anchor < 0 && a <= head && head <= b && insert.startsWith('\n')
        ? lineBreak(tr.startState, hidden, insert)
        : null
    if (broken) anchor = broken.anchor
    changes.push(broken?.change ?? { from: a, to: b, insert: text })
  })
  if (anchor < 0) return null
  const userEvent = tr.annotation(Transaction.userEvent)
  return { changes, selection: { anchor }, effects: tr.effects, userEvent, scrollIntoView: tr.scrollIntoView }
}

// Whether pasted lines are all text of the paragraph that they are pasted into, where a
// format can go over several lines.
function staysParagraph(state: EditorState, pos: number, lines: string[]) {
  const block = enclosing(treeTo(state, pos).resolveInner(pos), isTextBlock)
  return (
    !/Heading/.test(block?.name ?? '') &&
    lines.map(splitLine).every(({ prefix, text }) => !prefix.trim() && /^[\p{L}\p{N}(["'„“]/u.test(text))
  )
}

// Several lines that are pasted into formatted text, or a line break over a part of it. The
// first line takes the place of the selection, as if it were pasted alone. Then the line breaks.
function partLines(tr: Transaction, { from, to, insert }: Span & { insert: string }): TransactionSpec | null {
  const state = tr.startState
  const event = tr.annotation(Transaction.userEvent)
  const [first, ...rest] = insert.split('\n')
  if (!rest.length || (event === 'input.paste' && staysParagraph(state, from, rest))) return null
  const changes = { from, to, insert: first }
  const alone = state.update({
    changes,
    selection: { anchor: from + first.length },
    userEvent: first ? event : 'delete.selection',
    filter: false,
  })
  const spec = input(alone)
  const start = spec === alone ? alone : state.update(spec, { filter: false })
  const live = start.state.facet(formatting)
  const broken = live && lineBreak(start.state, live.hidden, insert.slice(first.length))
  if (!broken) return null
  return {
    changes: start.changes.compose(start.state.changes(broken.change)),
    selection: { anchor: broken.anchor },
    effects: tr.effects,
    userEvent: event,
    scrollIntoView: tr.scrollIntoView,
  }
}

// Where the visible text behind the mark of a list item starts, inside the formats that
// start there too.
function textBehind(hidden: DecorationSet, mark: number) {
  let pos = mark
  for (let next = edge(hidden, pos, true); next; next = edge(hidden, pos, true)) pos = next.to
  return pos
}

// Whether the caret goes back from the start of a list item's text to the front of its
// mark. From anywhere else it goes to the text first.
function leavesText(state: EditorState, hidden: DecorationSet, target: number) {
  const { head } = state.selection.main
  const mark = markStart(state, state.doc.lineAt(target))
  return mark === target && head >= mark && head <= textBehind(hidden, mark)
}

// Skip invisible boundaries and one visible grapheme on a single keypress. The caret
// also stops in front of the mark of a list item on its way back.
// Keep the outside stop at a line edge, so typing can leave a styled run.
function move(view: EditorView, right: boolean, extend: boolean) {
  const { state } = view,
    live = state.facet(formatting),
    { main } = state.selection
  if (!live || state.selection.ranges.length !== 1 || (!extend && !main.empty)) return false
  const forward = (view.textDirectionAt(main.head) === Direction.LTR) === right
  let pos = main.head
  let prefix = false
  for (let next = edge(live.hidden, pos, forward); next; next = edge(live.hidden, pos, forward)) {
    prefix ||= next.guard === 'prefix'
    pos = forward ? next.to : next.from
  }
  if (pos === main.head) return false
  const line = state.doc.lineAt(pos)
  const boundary = forward ? line.to : line.from
  const mark = prefix && !extend ? markStart(state, line) : undefined
  if (mark !== undefined && (forward ? mark === main.head : mark < main.head))
    pos = forward ? pastPrefix(state, mark) : mark
  else if (pos !== boundary || prefix) pos = view.moveByChar(EditorSelection.cursor(pos), forward).head
  view.dispatch({
    selection: { anchor: extend ? main.anchor : pos, head: pos },
    userEvent: 'select',
    scrollIntoView: true,
  })
  return true
}

// A step of one word back from the start of an item's text stops in front of its mark too. From
// the start of another line it passes the hidden marker, which would hold the caret there.
function moveWord(view: EditorView, right: boolean, extend: boolean) {
  const { state } = view,
    live = state.facet(formatting),
    { main, ranges } = state.selection
  const { head } = main
  const forward = (view.textDirectionAt(head) === Direction.LTR) === right
  if (!live || forward || ranges.length !== 1 || (!extend && !main.empty)) return false
  const mark = extend ? undefined : markStart(state, state.doc.lineAt(head))
  if (mark !== undefined && head > mark && head <= textBehind(live.hidden, mark))
    return move(view, right, false)
  let pos = head
  for (
    let next = edge(live.hidden, pos, false);
    next?.guard === 'prefix';
    next = edge(live.hidden, pos, false)
  )
    pos = next.from
  if (pos === head) return false
  pos = view.moveByGroup(EditorSelection.cursor(pos), false).head
  view.dispatch({
    selection: { anchor: extend ? main.anchor : pos, head: pos },
    userEvent: 'select',
    scrollIntoView: true,
  })
  return true
}

// A collapsed delimiter is not a character. Backspace after a link should
// erase the last letter of its label, not its entire destination.
function deletion(state: EditorState, hidden: DecorationSet, forward: boolean) {
  const { doc } = state
  let pos = state.selection.main.head
  const first = edge(hidden, pos, forward)
  if (!first) return
  let next: Edge | undefined = first
  while (next && next.guard !== 'prefix') {
    pos = forward ? next.to : next.from
    next = edge(hidden, pos, forward)
  }
  if (next) {
    const start = pos
    while (next?.guard === 'prefix') {
      pos = forward ? next.to : next.from
      next = edge(hidden, pos, forward)
    }
    return { from: Math.min(start, pos), to: Math.max(start, pos) }
  }
  const line = doc.lineAt(pos)
  const other = line.from + findClusterBreak(line.text, pos - line.from, forward, true)
  if (other !== pos) return { from: Math.min(pos, other), to: Math.max(pos, other) }
  if (first.guard !== 'prefix') return { unwrap: first.guard }
}

function input(tr: Transaction): TransactionSpec {
  const state = tr.startState,
    live = state.facet(formatting)
  if (!live || state.selection.ranges.length !== 1 || tr.annotation(Transaction.remote)) return tr
  if (!live.hidden.size && !state.field(pending)?.styles.length) return tr
  const { doc } = state,
    { hidden } = live,
    sel = state.selection.main
  const openOf = (span: InlineSpan) => doc.sliceString(span.from, span.start)
  const closeOf = (span: InlineSpan) => doc.sliceString(span.end, span.to)
  if (!tr.docChanged) {
    // A click or Home can land on the invisible side of a leading marker.
    if (!tr.selection?.main.empty || !tr.isUserEvent('select')) return tr
    let pos = tr.selection.main.head
    if (!tr.isUserEvent('select.pointer') && leavesText(state, hidden, pos)) return tr
    for (let next = edge(hidden, pos, true); next?.guard === 'prefix'; next = edge(hidden, pos, true))
      pos = next.to
    if (pos === tr.selection.main.head) return tr
    return {
      selection: { anchor: pos },
      userEvent: tr.annotation(Transaction.userEvent),
      scrollIntoView: tr.scrollIntoView,
    }
  }
  const event = tr.annotation(Transaction.userEvent)
  if (!tr.isUserEvent('delete') && event !== 'input.type' && event !== 'input.paste' && event !== 'input')
    return tr
  if (event === 'input' && sel.empty) {
    const broken = breakLine(tr, hidden)
    if (broken) return broken
  }
  const change = singleChange(tr)
  if (!change) return tr
  if (event === 'input.paste' || (event === 'input' && !sel.empty)) {
    const parted = partLines(tr, change)
    if (parted) return parted
  }
  let { from, to } = change
  const { insert } = change
  const originalFrom = from,
    originalTo = to
  const spec = { userEvent: event, scrollIntoView: tr.scrollIntoView, effects: tr.effects }
  if (from === to && sel.empty) {
    for (let next = edge(hidden, from, true); next?.guard === 'prefix'; next = edge(hidden, from, true))
      from = to = next.to
    const waiting = state.field(pending)
    if (waiting?.styles.length && !insert.includes('\n')) {
      if (!insert.trim())
        return { ...spec, changes: tr.changes, selection: tr.selection, effects: prepare.of(waiting) }
      let left = '',
        right = ''
      if (waiting.resume) {
        from = waiting.resume.from
        left = state.sliceDoc(waiting.resume.to, to)
        right = state.sliceDoc(from, waiting.resume.to)
      } else {
        const opening = waiting.styles.map((kind) => spans[kind][1])
        const closing = waiting.styles.map((kind) => spans[kind][2] ?? spans[kind][1])
        const ended = touching(hidden, from, false),
          started = touching(hidden, to, true)
        const before = joined(ended.map(closeOf), opening),
          behind = joined(closing, started.map(openOf))
        if (before) from = ended[before - 1].end
        if (behind) to = started[behind - 1].start
        left = opening.slice(before).join('')
        right = closing.slice(behind).reverse().join('')
      }
      const body = insert.trimEnd(),
        end = from + left.length + body.length
      return {
        ...spec,
        changes: { from, to, insert: left + body + right + insert.slice(body.length) },
        selection: { anchor: insert === body ? end : from + left.length + insert.length + right.length },
      }
    }
    if (!insert.trim()) {
      let pos = from
      const styles: Style[] = []
      for (
        let next = edge(hidden, pos, true);
        next && next.guard !== 'prefix' && next.guard.end === pos;
        next = edge(hidden, pos, true)
      ) {
        const delimiter = state.sliceDoc(next.guard.from, next.guard.start)
        const kind = (Object.keys(spans) as (keyof typeof spans)[]).find((k) => spans[k][1] === delimiter)
        if (kind && kind !== 'link') styles.unshift(kind)
        pos = next.to
      }
      if (pos !== from)
        return {
          ...spec,
          changes: { from: pos, insert },
          selection: { anchor: pos + insert.length },
          effects:
            styles.length && !insert.includes('\n')
              ? prepare.of({ styles, resume: { from, to: pos } })
              : tr.effects,
        }
      // "** bold**" isn't bold: a space at the start goes before the marks.
      pos = outside(hidden, from, false)
      if (pos !== from)
        return { ...spec, changes: { from: pos, insert }, selection: { anchor: from + insert.length } }
    }
    if (from !== originalFrom)
      return { ...spec, changes: { from, insert }, selection: { anchor: from + insert.length } }
    return tr
  }
  if (!insert && sel.empty && (event === 'delete.backward' || event === 'delete.forward')) {
    const range = deletion(state, hidden, event === 'delete.forward')
    if (range?.unwrap) {
      const { from, start, end, to } = range.unwrap
      return {
        ...spec,
        changes: [
          { from, to: start },
          { from: end, to },
        ],
        selection: { anchor: from },
      }
    }
    if (range) ({ from, to } = range)
  }
  // Preserve both halves of spans partially crossed by a selection, and
  // remove both halves when deleting their final visible character.
  const blank = !insert.trim()
  // The parts that stay at both sides, from the outside in.
  const closing: InlineSpan[] = [],
    opening: InlineSpan[] = []
  hidden.between(from, to, (a, b, value) => {
    const span: Edge['guard'] | undefined = value.spec.guard
    if (!span || span === 'prefix' || from >= span.to || to <= span.from) return
    if (from <= span.start && to >= span.end) {
      if (!blank && from >= span.from && to <= span.to) {
        from = span.start
        to = span.end
      } else {
        from = Math.min(from, span.from)
        to = Math.max(to, span.to)
      }
    } else if (a === span.from && from < b && to >= b) {
      from = Math.min(from, a)
      opening.push(span)
    } else if (b === span.to && to > a && from <= a) {
      to = Math.max(to, b)
      closing.unshift(span)
    }
  })
  if (blank && !closing.length && !opening.length) {
    for (;;) {
      const outer = edge(hidden, from, false)?.guard
      if (!outer || outer === 'prefix' || outer.start !== from || outer.end !== to) break
      from = outer.from
      to = outer.to
    }
  }
  // Marks beside a space are no marks, as in "**one **". What is left of a format ends
  // before the space, or starts after it.
  const spaceBefore = /[ \t]*$/.exec(doc.sliceString(doc.lineAt(from).from, from))![0]
  const spaceAfter = /^[ \t]*/.exec(doc.sliceString(to, doc.lineAt(to).to))![0]
  if (blank && (spaceBefore || insert)) {
    closing.unshift(...atEdge(hidden, to, true).reverse())
    to = outside(hidden, to, true)
  }
  if (blank && (spaceAfter || insert)) {
    opening.unshift(...atEdge(hidden, from, false).reverse())
    from = outside(hidden, from, false)
  }
  if (!insert && !spaceBefore && !spaceAfter) {
    const left = [...closing, ...touching(hidden, from, false)],
      right = [...opening, ...touching(hidden, to, true)]
    const count = joined(left.map(closeOf), right.map(openOf))
    if (count > closing.length) from = left[count - 1].end
    if (count > opening.length) to = right[count - 1].start
    closing.splice(0, count)
    opening.splice(0, count)
  }
  let before = closing.map(closeOf).reverse().join(''),
    after = opening.map(openOf).join('')
  if (before) {
    from -= spaceBefore.length
    before += spaceBefore
  }
  if (after) {
    to += spaceAfter.length
    after = spaceAfter + after
  }
  if (from === originalFrom && to === originalTo && !before && !after) return tr
  return {
    ...spec,
    changes: { from, to, insert: before + insert + after },
    selection: { anchor: from + before.length + insert.length },
    annotations: ownMarkup.of({ before: before.length, after: after.length }),
  }
}

const formats = [
  'bold',
  'italic',
  'underline',
  'strike',
  'highlight',
  'code',
  'link',
  'text',
  'h1',
  'h2',
  'h3',
  'number',
  'bullet',
  'task',
  'quote',
  'alignLeft',
  'alignCenter',
  'alignRight',
] satisfies Format[]

// Keep link actions quiet when a note opens or regains focus programmatically,
// until the user clicks or moves the caret into a link.
export const armLinkActions = StateEffect.define<boolean>()
const linkActionsArmed = StateField.define<boolean>({
  create: () => false,
  update(armed, tr) {
    if (tr.selection && !tr.annotation(Transaction.remote)) armed = true
    for (const effect of tr.effects) if (effect.is(armLinkActions)) armed = effect.value
    return armed
  },
})

export const formatKeys = [
  pending,
  linkEditor,
  linkActionsArmed,
  EditorView.focusChangeEffect.of((state, focused) => {
    if (!focused && !document.hasFocus()) return null
    return !focused && state.field(linkActionsArmed) ? armLinkActions.of(false) : null
  }),
  EditorView.domEventObservers({
    mousedown(event, view) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey) return
      if (!view.state.field(linkActionsArmed)) view.dispatch({ effects: armLinkActions.of(true) })
    },
  }),
  showTooltip.compute([formatting, linkEditor, linkActionsArmed, 'selection'], (state) => {
    const live = state.facet(formatting)
    if (!live) return null
    const editing = state.field(linkEditor)
    if (editing) return editing
    const { head, empty } = state.selection.main
    if (!empty || !live.focused || !state.field(linkActionsArmed)) return null
    const link = live.links.find((l) => l.from < head && head < l.to)
    return link ? linkActions(state, live, link) : null
  }),
  EditorState.transactionFilter.of(input),
  keymap.of([
    { key: 'ArrowLeft', run: (v) => move(v, false, false), shift: (v) => move(v, false, true) },
    { key: 'ArrowRight', run: (v) => move(v, true, false), shift: (v) => move(v, true, true) },
    {
      key: 'Ctrl-ArrowLeft',
      mac: 'Alt-ArrowLeft',
      run: (v) => moveWord(v, false, false),
      shift: (v) => moveWord(v, false, true),
    },
    {
      key: 'Ctrl-ArrowRight',
      mac: 'Alt-ArrowRight',
      run: (v) => moveWord(v, true, false),
      shift: (v) => moveWord(v, true, true),
    },
  ]),
  commandKeys(
    Object.fromEntries(
      formats.map((kind) => [
        kind,
        (view: EditorView) => {
          if (view.state.readOnly || (kind === 'link' && view.state.selection.main.empty)) return false
          if ((isBlockType(kind) || isAlignFormat(kind)) && view.state.facet(inCell)) return false
          if (isAlignFormat(kind) && view.state.facet(inMessage)) return false
          view.dispatch(formatSelection(view.state, kind))
          return true
        },
      ]),
    ),
  ),
]
