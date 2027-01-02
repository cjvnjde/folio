import { EditorSelection, type EditorState, type TransactionSpec } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { shownSections } from '../folding/folds'
import { allAlignments } from '../marks/aligned'
import { isAlignTagLine, type Alignment } from '../text/alignment'
import { treeTo } from '../text/syntax'
import { belowHeader } from './headerEdges'

const indivisible =
  /^(?:FencedCode|CodeBlock|Table|DisplayMath|Blockquote|FrameBlock|FrameCode|SetextHeading[12])$/

function enclosingBlock(node: SyntaxNode | null) {
  let found: SyntaxNode | null = null
  for (let cur = node; cur; cur = cur.parent) {
    if (indivisible.test(cur.name)) found = cur
  }
  return found
}

// Resolves the 1-based line range covered by the selection, snapping out of
// frontmatter and expanding to enclosing indivisible blocks (such as code or callouts).
function targetLines(state: EditorState): { first: number; last: number } | null {
  const { doc, selection } = state
  const below = belowHeader(state)
  const { from, to } = below === null ? selection.main : { from: below, to: below }
  let first = doc.lineAt(from).number
  let last = doc.lineAt(Math.max(from, to - 1)).number
  const tree = treeTo(state, doc.line(Math.min(last + 1, doc.lines)).to)

  // Never wrap YAML frontmatter.
  const header = tree.topNode.firstChild
  if (header?.name === 'Frontmatter') {
    const headerLast = doc.lineAt(header.to).number
    if (last <= headerLast) return null
    first = Math.max(first, headerLast + 1)
  }

  for (let n = first; n <= last; n++) {
    const line = doc.line(n)
    const end = line.from + line.text.trimEnd().length
    const block = enclosingBlock(tree.resolveInner(end, -1))
    if (!block) continue
    first = Math.min(first, doc.lineAt(block.from).number)
    last = Math.max(last, doc.lineAt(block.to).number)
  }

  // Never split a collapsible <details> block by wrapping only its opening or closing tag.
  for (let grew = true; grew;) {
    grew = false
    for (const { section } of shownSections(state)) {
      if (!section.details) continue
      const sFirst = doc.lineAt(section.from).number
      const sLast = doc.lineAt(section.to).number
      const bodyFirst = doc.lineAt(section.details.body).number
      const bodyLast = doc.lineAt(section.details.end).number
      const strictlyInBody = first >= bodyFirst && last <= bodyLast
      const overlaps = first <= sLast && last >= sFirst
      if (overlaps && !strictlyInBody && (first > sFirst || last < sLast)) {
        first = Math.min(first, sFirst)
        last = Math.max(last, sLast)
        grew = true
      }
    }
  }
  return first <= last ? { first, last } : null
}

/** The alignment shared by all selected lines, or null if mixed. */
export function currentAlignment(state: EditorState): Alignment | null {
  const target = targetLines(state)
  if (!target) return 'left'
  const { doc } = state
  const blocks = allAlignments(state)
  let found: Alignment | null = null
  for (let n = target.first; n <= target.last; n++) {
    const line = doc.line(n)
    if (isAlignTagLine(line.text)) continue
    if (target.first < target.last && !line.text.trim()) continue
    let align: Alignment = 'left'
    for (const block of blocks) {
      if (line.from >= block.body && line.to <= block.end) align = block.align
    }
    if (found && found !== align) return null
    found = align
  }
  return found ?? 'left'
}

interface SourceLine {
  number: number
  text: string
  align: Alignment
}

function trimBlankEdges(lines: SourceLine[]): {
  lead: SourceLine[]
  body: SourceLine[]
  trail: SourceLine[]
} {
  let start = 0
  while (start < lines.length && !lines[start].text.trim()) start++
  let end = lines.length
  while (end > start && !lines[end - 1].text.trim()) end--
  if (start === end) return { lead: [], body: lines, trail: [] }
  return { lead: lines.slice(0, start), body: lines.slice(start, end), trail: lines.slice(end) }
}

/**
 * Aligns the selected lines using portable <div align="center"> / <div align="right">
 * wrappers, unwrapping back to plain Markdown for left alignment, splitting partially
 * re-aligned wrappers and merging adjacent blocks with the same alignment.
 */
export function alignFormat(state: EditorState, requested: Alignment, toggle = true): TransactionSpec {
  const target = targetLines(state)
  if (!target) return {}
  const { doc } = state
  const blocks = allAlignments(state)

  // Toggle back to left if all selected lines already have the requested non-left alignment.
  const current = currentAlignment(state)
  const nextAlign: Alignment = toggle && requested !== 'left' && current === requested ? 'left' : requested

  // Find the span of lines covering target plus any overlapping alignment wrappers
  // (and immediately adjacent wrappers with the same nextAlign, so they merge cleanly).
  let spanFirst = target.first
  let spanLast = target.last
  const isBlankRange = (a: number, b: number) => {
    for (let n = a; n <= b; n++) if (doc.line(n).text.trim()) return false
    return true
  }
  for (let grew = true; grew;) {
    grew = false
    for (const block of blocks) {
      const bFirst = doc.lineAt(block.from).number
      const bLast = doc.lineAt(block.to).number
      const overlaps = bFirst <= spanLast && bLast >= spanFirst
      const adjacentSame =
        nextAlign !== 'left' &&
        block.align === nextAlign &&
        ((bLast < spanFirst && isBlankRange(bLast + 1, spanFirst - 1)) ||
          (bFirst > spanLast && isBlankRange(spanLast + 1, bFirst - 1)))
      if (overlaps || adjacentSame) {
        if (bFirst < spanFirst) {
          spanFirst = bFirst
          grew = true
        }
        if (bLast > spanLast) {
          spanLast = bLast
          grew = true
        }
      }
    }
  }

  // Collect body lines inside [spanFirst, spanLast], skipping wrapper tag lines and their
  // single separator blank lines.
  const hiddenLines = new Set<number>()
  for (const block of blocks) {
    const bFirst = doc.lineAt(block.from).number
    const bLast = doc.lineAt(block.to).number
    if (bLast < spanFirst || bFirst > spanLast) continue
    const bodyFirst = doc.lineAt(block.body).number
    const tailFirst = doc.lineAt(block.tail).number
    for (let n = bFirst; n < bodyFirst; n++) hiddenLines.add(n)
    for (let n = tailFirst; n <= bLast; n++) hiddenLines.add(n)
  }

  const lineAlign = (n: number): Alignment => {
    if (n >= target.first && n <= target.last) return nextAlign
    const line = doc.line(n)
    let align: Alignment = 'left'
    for (const block of blocks) {
      if (line.from >= block.body && line.to <= block.end) align = block.align
    }
    return align
  }

  const sourceLines: SourceLine[] = []
  for (let n = spanFirst; n <= spanLast; n++) {
    if (hiddenLines.has(n)) continue
    sourceLines.push({ number: n, text: doc.line(n).text, align: lineAlign(n) })
  }
  if (!sourceLines.length) return {}

  // Group into contiguous segments by alignment. Blank lines strictly between two
  // different alignments belong outside wrappers rather than inside them.
  const rawSegments: { align: Alignment; lines: SourceLine[] }[] = []
  for (const line of sourceLines) {
    const prev = rawSegments.at(-1)
    if (prev && prev.align === line.align) prev.lines.push(line)
    else rawSegments.push({ align: line.align, lines: [line] })
  }

  // Normalize blank edges on non-left segments so tags hug real content cleanly.
  const normalized: { align: Alignment; lines: SourceLine[] }[] = []
  const pushSegment = (
    list: { align: Alignment; lines: SourceLine[] }[],
    align: Alignment,
    lines: SourceLine[],
  ) => {
    if (!lines.length) return
    const prev = list.at(-1)
    if (prev && prev.align === align) prev.lines.push(...lines)
    else list.push({ align, lines: [...lines] })
  }
  for (const seg of rawSegments) {
    if (seg.align === 'left') {
      pushSegment(normalized, 'left', seg.lines)
      continue
    }
    const { lead, body, trail } = trimBlankEdges(seg.lines)
    if (lead.length) pushSegment(normalized, 'left', lead)
    pushSegment(normalized, seg.align, body)
    if (trail.length) pushSegment(normalized, 'left', trail)
  }

  // Merge adjacent non-left segments of the same alignment when separated only by blank lines.
  const segments: { align: Alignment; lines: SourceLine[] }[] = []
  for (let i = 0; i < normalized.length; i++) {
    const seg = normalized[i]
    const prev = segments.at(-1)
    const next = normalized[i + 1]
    if (
      seg.align === 'left' &&
      prev &&
      next &&
      prev.align !== 'left' &&
      prev.align === next.align &&
      seg.lines.every((line) => !line.text.trim())
    ) {
      prev.lines.push(...seg.lines, ...next.lines)
      i++
      continue
    }
    pushSegment(segments, seg.align, seg.lines)
  }

  // Serialize segments and record where each original line lands so selection maps precisely.
  const outLines: string[] = []
  const lineStartOffset = new Map<number, number>()
  const lb = state.lineBreak
  let cursor = 0
  const emit = (text: string, originalNumber?: number) => {
    if (outLines.length) cursor += lb.length
    if (originalNumber !== undefined) lineStartOffset.set(originalNumber, cursor)
    outLines.push(text)
    cursor += text.length
  }

  const startsWrapped = segments[0]?.align !== 'left'
  const endsWrapped = segments.at(-1)?.align !== 'left'
  const tightAbove = startsWrapped && spanFirst > 1 && !!doc.line(spanFirst - 1).text.trim()
  const tightBelow = endsWrapped && spanLast < doc.lines && !!doc.line(spanLast + 1).text.trim()
  if (tightAbove) emit('')

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    const prev = segments[i - 1]
    // Ensure a blank separator line between a wrapper boundary and adjacent blocks.
    if (prev && (prev.align !== 'left' || seg.align !== 'left')) {
      const prevEndedBlank = outLines.length > 0 && !outLines.at(-1)!.trim()
      const nextStartsBlank = seg.align === 'left' && !seg.lines[0].text.trim()
      if (!prevEndedBlank && !nextStartsBlank) emit('')
    }
    if (seg.align === 'left') {
      for (const line of seg.lines) emit(line.text, line.number)
    } else {
      emit(`<div align="${seg.align}">`)
      emit('')
      for (const line of seg.lines) emit(line.text, line.number)
      emit('')
      emit('</div>')
    }
  }
  // CommonMark HTML block type 6 (</div>) ends at a blank line, so keep one before following text.
  if (tightBelow) emit('')

  const from = doc.line(spanFirst).from
  const to = doc.line(spanLast).to
  const insert = outLines.join(lb)
  if (doc.sliceString(from, to) === insert) return {}

  const mapPos = (pos: number) => {
    if (pos < from) return pos
    if (pos > to) return pos + (insert.length - (to - from))
    const line = doc.lineAt(pos)
    const mapped = lineStartOffset.get(line.number)
    if (mapped !== undefined) return from + mapped + Math.min(pos - line.from, line.length)
    // Caret was on a removed tag line; place it at the start of the first visible line in the span.
    const firstMapped = lineStartOffset.get(sourceLines[0].number) ?? 0
    return from + firstMapped
  }

  const { anchor, head } = state.selection.main
  return {
    changes: { from, to, insert },
    selection: EditorSelection.single(mapPos(anchor), mapPos(head)),
  }
}
