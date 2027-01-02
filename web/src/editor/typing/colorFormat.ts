import { EditorSelection, type ChangeSpec, type EditorState, type TransactionSpec } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { mediaLine } from '../../markdown/grammar'
import { enclosing, isOwnBlock, isTextBlock, linkUrl } from '../../markdown/nodes'
import {
  highlightColorDelimiters,
  highlightColorId,
  matchColorSpanOpen,
  matchHighlightMarkOpen,
  textColorDelimiters,
  textColorId,
  type HighlightColorId,
  type TextColorId,
} from '../../markdown/textColors'
import { isDictated } from '../../vault/dictated'
import { linkTarget } from '../../vault/links'
import { titleAt } from '../folding/folds'
import { formatting, type InlineSpan } from '../text/presentation'
import { treeTo } from '../text/syntax'
import type { Span } from '../text/textChanges'

/**
 * Active text color and highlight color across the current selection:
 * - ''        default / none (no color applied)
 * - paletteId ('red', 'yellow', ...) or custom '#rrggbb' when uniform
 * - null      mixed across the selection
 */
export interface ActiveColors {
  text: string | null
  highlight: string | null
}

type Layer = 'text' | 'highlight'
type Delimiters = readonly [open: string, close: string]
type StyleKey = 'highlight' | 'text' | 'strong' | 'emphasis' | 'underline' | 'strike'
type Styles = Partial<Record<StyleKey, Delimiters>>

// Canonical outside-in nesting order so re-serialized inline formatting never
// emits interleaved/overlapping HTML or Markdown tags.
const STYLE_ORDER: readonly StyleKey[] = ['highlight', 'text', 'strong', 'emphasis', 'underline', 'strike']

const NODE_TO_STYLE: Record<string, StyleKey> = {
  Highlight: 'highlight',
  HighlightColor: 'highlight',
  TextColor: 'text',
  StrongEmphasis: 'strong',
  Emphasis: 'emphasis',
  Underline: 'underline',
  Strikethrough: 'strike',
}

const isSplittable = (name: string) => name in NODE_TO_STYLE
const isLayerNode = (layer: Layer, name: string) =>
  layer === 'text' ? name === 'TextColor' : name === 'Highlight' || name === 'HighlightColor'

const hasOwnLines = (name: string) => isOwnBlock(name) || name === 'Frontmatter' || name === 'HorizontalRule'
const marker = /^(?:#{1,6}[ \t]+|\[(?:[ xX]?|![\w-]+)\](?:[ \t]+|$)|\[\^[^\s[\]]+\]:[ \t]*)/

interface GuardEdge {
  from: number
  to: number
  guard: InlineSpan | 'prefix'
}

function edge(hidden: DecorationSet, pos: number, forward: boolean) {
  let result: GuardEdge | undefined
  hidden.between(pos, pos, (from, to, value) => {
    if (value.spec.guard && (forward ? from : to) === pos) result = { from, to, guard: value.spec.guard }
  })
  return result
}

function selectedRange(state: EditorState): Span {
  const live = state.facet(formatting)
  let { from, to } = state.selection.main
  if (live && from !== to) {
    for (
      let next = edge(live.hidden, from, true);
      next?.guard === 'prefix' && next.to <= to;
      next = edge(live.hidden, from, true)
    )
      from = next.to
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

/** Label bounds of a Markdown link `[label](url)`, if it is a normal inline link. */
function linkLabelBounds(node: SyntaxNode): Span | null {
  if (node.name !== 'Link') return null
  const marks = node.getChildren('LinkMark')
  if (marks.length < 2 || !linkUrl(node)) return null
  return { from: marks[0].to, to: marks[1].from }
}

/**
 * Expands [from, to] only over unsplittable/atomic spans (code, math, links, HTML tags)
 * while recursing through all splittable formatting spans so partial selections across
 * nested colors/highlights/emphasis can split cleanly without corrupting tags.
 */
function expandAtomic(container: SyntaxNode, span: Span): Span {
  let { from, to } = span
  let changed = true
  while (changed) {
    changed = false
    for (let node = container.firstChild; node; node = node.nextSibling) {
      if (node.to <= from) continue
      if (node.from >= to) break
      if (from <= node.from && node.to <= to) continue

      const { name, firstChild, lastChild } = node
      if (isSplittable(name) && firstChild && lastChild) {
        // Keep splittable delimiter tags out of the raw selection edge if touched partially.
        const inner = expandAtomic(node, { from, to })
        if (inner.from !== from || inner.to !== to) {
          from = inner.from
          to = inner.to
          changed = true
        }
        continue
      }
      const label = linkLabelBounds(node)
      if (label && label.from <= from && to <= label.to) {
        const inner = expandAtomic(node, { from, to })
        if (inner.from !== from || inner.to !== to) {
          from = inner.from
          to = inner.to
          changed = true
        }
        continue
      }
      const nextFrom = Math.min(from, node.from)
      const nextTo = Math.max(to, node.to)
      if (nextFrom !== from || nextTo !== to) {
        from = nextFrom
        to = nextTo
        changed = true
      }
    }
  }
  return { from, to }
}

interface BlockTarget {
  container: SyntaxNode | null
  span: Span
}

function selectedTargets(state: EditorState): BlockTarget[] {
  const { from, to } = selectedRange(state)
  const targets: BlockTarget[] = []
  const add = (container: SyntaxNode | null, a: number, b: number) => {
    const text = state.sliceDoc(a, b)
    const start = /^(?:[^\S\n]*\n[\s>]*)?\s*/.exec(text)![0].length
    const end = /\s*(?:\n[\s>]*)?$/.exec(text)!.index
    if (start >= end) return
    const trimmed = { from: a + start, to: a + end }
    targets.push({ container, span: container ? expandAtomic(container, trimmed) : trimmed })
  }
  let blocks = 0
  treeTo(state, to).iterate({
    from,
    to,
    enter({ node }) {
      if (!isTextBlock(node.name)) return
      const text = state.sliceDoc(node.from, node.to)
      const { lastChild } = node
      const end = lastChild?.name === 'HeaderMark' && lastChild.from > node.from ? lastChild.from : node.to
      blocks++
      if (!mediaLine.test(text))
        add(node, Math.max(from, node.from + (marker.exec(text)?.[0].length ?? 0)), Math.min(to, end))
      return false
    },
  })
  if (blocks) return targets
  add(null, from, to)
  return targets.flatMap(({ span }): BlockTarget[] => {
    const node = treeTo(state, span.to).resolveInner(span.from, 1)
    const cell = enclosing(node, (name) => name === 'TableCell')
    if (cell && span.to <= cell.to) return [{ container: cell, span: expandAtomic(cell, span) }]
    const block = enclosing(node, hasOwnLines)
    // Never inject color/highlight HTML inside code blocks, display math, HTML blocks, or frontmatter.
    return block ? [] : [{ container: null, span }]
  })
}

function delimitersOf(state: EditorState, node: SyntaxNode): Delimiters | null {
  if (!node.firstChild || !node.lastChild) return null
  return [state.sliceDoc(node.from, node.firstChild.to), state.sliceDoc(node.lastChild.from, node.to)]
}

function colorValue(layer: Layer, delimiters?: Delimiters): string {
  if (!delimiters) return ''
  const [open] = delimiters
  if (layer === 'highlight') {
    if (open === '==') return 'yellow'
    const hex = matchHighlightMarkOpen(open)?.color
    return hex ? (highlightColorId(hex) ?? hex) : ''
  }
  const hex = matchColorSpanOpen(open)?.color
  return hex ? (textColorId(hex) ?? hex) : ''
}

interface Segment {
  text: string
  styles: Styles
  selected: boolean
  /** Media embeds, images, footnotes, and dictated marks that should not be wrapped in color/highlight. */
  unstyleable?: boolean
}

function isUnstyleable(state: EditorState, node: SyntaxNode): boolean {
  const { name } = node
  if (name === 'Image' || name === 'WikiEmbed' || name === 'Footnote' || name === 'QuoteMark') return true
  if (name === 'HTMLTag') return /^<img\b/i.test(state.sliceDoc(node.from, node.to))
  if (name === 'Link') {
    const url = linkUrl(node)
    const marks = node.getChildren('LinkMark')
    if (url && marks.length >= 2) {
      const label = state.sliceDoc(marks[0].to, marks[1].from)
      const path = linkTarget(state.sliceDoc(url.from, url.to), false)
      return isDictated(label, path)
    }
  }
  return false
}

/**
 * Decomposes [scopeFrom, scopeTo] inside `root` into flat ordered segments, splitting
 * plain text cleanly at `selFrom` / `selTo` and preserving every atomic node verbatim.
 */
function decompose(
  state: EditorState,
  root: SyntaxNode,
  scopeFrom: number,
  scopeTo: number,
  selFrom: number,
  selTo: number,
): Segment[] {
  const { doc } = state
  const segments: Segment[] = []

  function pushText(from: number, to: number, styles: Styles, atomic: boolean, unstyleable = false) {
    if (from >= to) return
    if (atomic) {
      const selected = from >= selFrom && to <= selTo
      segments.push({ text: doc.sliceString(from, to), styles: { ...styles }, selected, unstyleable })
      return
    }
    const cuts = [from, to]
    if (selFrom > from && selFrom < to) cuts.push(selFrom)
    if (selTo > from && selTo < to) cuts.push(selTo)
    cuts.sort((a, b) => a - b)
    for (let i = 0; i < cuts.length - 1; i++) {
      const a = cuts[i]
      const b = cuts[i + 1]
      if (a >= b) continue
      segments.push({
        text: doc.sliceString(a, b),
        styles: { ...styles },
        selected: a >= selFrom && b <= selTo,
      })
    }
  }

  function walk(node: SyntaxNode, rangeFrom: number, rangeTo: number, styles: Styles) {
    let cursor = rangeFrom
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.to <= rangeFrom) continue
      if (child.from >= rangeTo) break
      const cFrom = Math.max(child.from, rangeFrom)
      const cTo = Math.min(child.to, rangeTo)
      if (cFrom > cursor) pushText(cursor, cFrom, styles, false)

      const styleKey = NODE_TO_STYLE[child.name]
      const delimiters = styleKey ? delimitersOf(state, child) : null
      if (styleKey && delimiters && child.firstChild && child.lastChild) {
        const innerFrom = Math.max(child.firstChild.to, rangeFrom)
        const innerTo = Math.min(child.lastChild.from, rangeTo)
        if (innerFrom < innerTo) {
          walk(child, innerFrom, innerTo, { ...styles, [styleKey]: delimiters })
        }
      } else {
        const label = linkLabelBounds(child)
        if (
          label &&
          child.from >= rangeFrom &&
          child.to <= rangeTo &&
          label.from <= selFrom &&
          selTo <= label.to
        ) {
          // Selection lives strictly inside a link label: decompose only the label text.
          pushText(child.from, label.from, styles, true)
          walk(child, label.from, label.to, styles)
          pushText(label.to, child.to, styles, true)
        } else {
          pushText(cFrom, cTo, styles, true, isUnstyleable(state, child))
        }
      }
      cursor = cTo
    }
    if (cursor < rangeTo) pushText(cursor, rangeTo, styles, false)
  }

  walk(root, scopeFrom, scopeTo, {})
  return segments
}

/** Finds the smallest ancestor inside `container` covering all splittable nodes touching [from, to]. */
function findScope(
  state: EditorState,
  container: SyntaxNode,
  from: number,
  to: number,
  styleKey?: StyleKey,
): { root: SyntaxNode; scopeFrom: number; scopeTo: number } {
  // If selection is strictly inside a Link label, scope stays inside that label.
  let root: SyntaxNode = container
  const resolved = treeTo(state, to).resolveInner(from, 1)
  const link = enclosing(resolved, (name) => name === 'Link')
  const label = link && linkLabelBounds(link)
  if (label && label.from <= from && to <= label.to) {
    root = link
  }

  let scopeFrom = from
  let scopeTo = to
  let grew = true
  while (grew) {
    grew = false
    for (let child = root.firstChild; child; child = child.nextSibling) {
      if (!isSplittable(child.name)) continue
      const overlaps = child.from < scopeTo && child.to > scopeFrom
      const adjacentSameStyle =
        styleKey !== undefined &&
        NODE_TO_STYLE[child.name] === styleKey &&
        (child.to === scopeFrom || child.from === scopeTo)
      if (!overlaps && !adjacentSameStyle) continue
      if (child.from < scopeFrom) {
        scopeFrom = child.from
        grew = true
      }
      if (child.to > scopeTo) {
        scopeTo = child.to
        grew = true
      }
    }
  }
  return { root, scopeFrom, scopeTo }
}

const sameDelimiters = (a?: Delimiters, b?: Delimiters) =>
  a === b || (!!a && !!b && a[0] === b[0] && a[1] === b[1])

interface Serialized {
  text: string
  selStart: number | null
  selEnd: number | null
}

/**
 * Serializes flat segments into properly nested Markdown/HTML using STYLE_ORDER,
 * pushing leading/trailing whitespace outside style boundaries and tracking the exact
 * offsets of the selected visible text.
 */
function serializeSegments(segments: Segment[], depth = 0): Serialized {
  if (!segments.length) return { text: '', selStart: null, selEnd: null }

  if (depth >= STYLE_ORDER.length) {
    let text = ''
    let selStart: number | null = null
    let selEnd: number | null = null
    for (const seg of segments) {
      if (seg.selected) {
        if (selStart === null) selStart = text.length
        selEnd = text.length + seg.text.length
      }
      text += seg.text
    }
    return { text, selStart, selEnd }
  }

  const key = STYLE_ORDER[depth]
  let out = ''
  let selStart: number | null = null
  let selEnd: number | null = null

  const append = (chunk: Serialized) => {
    const base = out.length
    if (chunk.selStart !== null && selStart === null) selStart = base + chunk.selStart
    if (chunk.selEnd !== null) selEnd = base + chunk.selEnd
    out += chunk.text
  }

  let i = 0
  while (i < segments.length) {
    const style = segments[i].styles[key]
    let j = i + 1
    while (j < segments.length && sameDelimiters(segments[j].styles[key], style)) j++
    const group = segments.slice(i, j)
    i = j

    if (!style) {
      append(serializeSegments(group, depth + 1))
      continue
    }

    const inner = serializeSegments(group, depth + 1)
    if (!inner.text.trim()) {
      append(inner)
      continue
    }

    // Keep separating spaces and line breaks outside opening/closing marks so Markdown
    // emphasis, quote/callout line breaks, and split color/highlight runs stay valid.
    const leadLen = /^[ \t\n]*/.exec(inner.text)![0].length
    const trailLen = /[ \t\n]*$/.exec(inner.text)![0].length
    const lead = inner.text.slice(0, leadLen)
    const body = inner.text.slice(leadLen, inner.text.length - trailLen)
    const trail = inner.text.slice(inner.text.length - trailLen)
    const [open, close] = style

    const wrappedText = lead + open + body + close + trail
    const mapOffset = (pos: number, bias: 'start' | 'end') => {
      if (pos < leadLen) return pos
      if (pos === leadLen) return bias === 'start' ? leadLen + open.length : pos
      if (pos < inner.text.length - trailLen) return pos + open.length
      if (pos === inner.text.length - trailLen)
        return bias === 'end' ? pos + open.length : pos + open.length + close.length
      return pos + open.length + close.length
    }

    append({
      text: wrappedText,
      selStart: inner.selStart === null ? null : mapOffset(inner.selStart, 'start'),
      selEnd: inner.selEnd === null ? null : mapOffset(inner.selEnd, 'end'),
    })
  }

  return { text: out, selStart, selEnd }
}

function enclosingLayerAtCaret(state: EditorState, layer: Layer, pos: number): SyntaxNode | null {
  for (let node: SyntaxNode | null = treeTo(state, pos).resolve(pos, 1); node; node = node.parent) {
    if (isLayerNode(layer, node.name) && node.firstChild && node.lastChild) return node
  }
  return null
}

/** Active text color and highlight color across the current selection (or caret). */
export function activeColors(state: EditorState): ActiveColors {
  const range = selectedRange(state)
  if (range.from === range.to) {
    const readAt = (layer: Layer) => {
      const node = enclosingLayerAtCaret(state, layer, range.from)
      return node ? colorValue(layer, delimitersOf(state, node) ?? undefined) : ''
    }
    return { text: readAt('text'), highlight: readAt('highlight') }
  }

  const targets = selectedTargets(state)
  if (!targets.length) return { text: '', highlight: '' }

  const readLayer = (layer: Layer): string | null => {
    let found: string | undefined
    for (const { container, span } of targets) {
      if (!container) {
        if (found === undefined) found = ''
        else if (found !== '') return null
        continue
      }
      const { root, scopeFrom, scopeTo } = findScope(state, container, span.from, span.to)
      const segments = decompose(state, root, scopeFrom, scopeTo, span.from, span.to)
      for (const seg of segments) {
        if (!seg.selected || seg.unstyleable || !seg.text.trim()) continue
        const val = colorValue(layer, seg.styles[layer])
        if (found === undefined) found = val
        else if (found !== val) return null
      }
    }
    return found ?? ''
  }

  return { text: readLayer('text'), highlight: readLayer('highlight') }
}

function applyStyleToTarget(
  state: EditorState,
  key: StyleKey,
  delimiters: Delimiters | null,
  target: BlockTarget,
): { change?: ChangeSpec; selFrom?: number; selTo?: number } {
  const { container, span } = target
  const { from, to } = span

  if (!container) {
    if (!delimiters) return {}
    const [open, close] = delimiters
    return {
      change: [
        { from, insert: open },
        { from: to, insert: close },
      ],
      selFrom: from + open.length,
      selTo: to + open.length,
    }
  }

  const { root, scopeFrom, scopeTo } = findScope(state, container, from, to, key)
  const segments = decompose(state, root, scopeFrom, scopeTo, from, to)
  for (const seg of segments) {
    if (!seg.selected || seg.unstyleable) continue
    if (delimiters) seg.styles[key] = delimiters
    else delete seg.styles[key]
  }
  const result = serializeSegments(segments)
  const original = state.sliceDoc(scopeFrom, scopeTo)
  if (result.text === original) return {}

  return {
    change: { from: scopeFrom, to: scopeTo, insert: result.text },
    selFrom: scopeFrom + (result.selStart ?? 0),
    selTo: scopeFrom + (result.selEnd ?? result.text.length),
  }
}

function applyStyleToTargets(
  state: EditorState,
  key: StyleKey,
  delimiters: Delimiters | null,
  targets: readonly BlockTarget[],
): TransactionSpec {
  if (!targets.length) return {}

  if (targets.length === 1) {
    const edit = applyStyleToTarget(state, key, delimiters, targets[0])
    if (!edit.change) return {}
    const changes = state.changes(edit.change)
    return {
      changes,
      selection: EditorSelection.single(edit.selFrom!, edit.selTo),
    }
  }

  const changesList: ChangeSpec[] = []
  let delta = 0
  let firstSelFrom: number | null = null
  let lastSelTo: number | null = null
  for (let i = 0; i < targets.length; i++) {
    const edit = applyStyleToTarget(state, key, delimiters, targets[i])
    if (!edit.change) continue
    changesList.push(edit.change)
    if (i === 0 && edit.selFrom !== undefined) firstSelFrom = edit.selFrom + delta
    if (i === targets.length - 1 && edit.selTo !== undefined) lastSelTo = edit.selTo + delta
    if (
      !Array.isArray(edit.change) &&
      'from' in edit.change &&
      'to' in edit.change &&
      'insert' in edit.change
    ) {
      const insertLen = typeof edit.change.insert === 'string' ? edit.change.insert.length : 0
      delta += insertLen - ((edit.change.to ?? edit.change.from) - edit.change.from)
    }
  }
  if (!changesList.length) return {}
  const changes = state.changes(changesList)
  const fallbackFrom = changes.mapPos(targets[0].span.from, 1)
  const fallbackTo = changes.mapPos(targets.at(-1)!.span.to, -1)
  return {
    changes,
    selection: EditorSelection.single(firstSelFrom ?? fallbackFrom, lastSelTo ?? fallbackTo),
  }
}

function applyLayer(
  state: EditorState,
  layer: Layer,
  targetId: string,
  delimiters: Delimiters | null,
  toggle: boolean,
): TransactionSpec {
  const { main } = state.selection
  if (titleAt(state, main.from) || titleAt(state, main.to)) return {}

  const current = activeColors(state)[layer]
  const effective = toggle && delimiters && current === targetId ? null : delimiters

  // Collapsed caret: recolor/unwrap enclosing span of this layer, or insert empty tags.
  if (main.empty) {
    const pos = selectedRange(state).from
    const at = treeTo(state, pos).resolveInner(pos, 1)
    if (!enclosing(at, (name) => name === 'TableCell') && enclosing(at, hasOwnLines)) return {}
    const outer = enclosingLayerAtCaret(state, layer, pos)
    if (outer?.firstChild && outer.lastChild) {
      const container = enclosing(outer, (name) => isTextBlock(name) || name === 'TableCell')
      const edit = applyStyleToTarget(state, layer, effective, {
        container,
        span: { from: outer.firstChild.to, to: outer.lastChild.from },
      })
      if (!edit.change) return {}
      const changes = state.changes(edit.change)
      return { changes, selection: { anchor: changes.mapPos(pos, effective ? 1 : -1) } }
    }
    if (!effective) return {}
    const [open, close] = effective
    return {
      changes: { from: pos, insert: open + close },
      selection: EditorSelection.single(pos + open.length),
    }
  }

  return applyStyleToTargets(state, layer, effective, selectedTargets(state))
}

export type InlineStyleFormat = 'bold' | 'italic' | 'underline' | 'strike'

const INLINE_STYLES: Record<InlineStyleFormat, { key: StyleKey; delimiters: Delimiters }> = {
  bold: { key: 'strong', delimiters: ['**', '**'] },
  italic: { key: 'emphasis', delimiters: ['*', '*'] },
  underline: { key: 'underline', delimiters: ['<u>', '</u>'] },
  strike: { key: 'strike', delimiters: ['~~', '~~'] },
}

const isColorOrHighlightNode = (name: string) =>
  name === 'TextColor' || name === 'HighlightColor' || name === 'Highlight'

/** Whether the current non-empty selection sits inside or overlaps any color or highlight span. */
export function touchesColorOrHighlight(state: EditorState): boolean {
  const { from, to } = selectedRange(state)
  if (from >= to) return false
  const tree = treeTo(state, to)
  for (let node: SyntaxNode | null = tree.resolve(from, 1); node; node = node.parent) {
    if (node.from < to && node.to > from && isColorOrHighlightNode(node.name)) return true
  }
  let found = false
  tree.iterate({
    from,
    to,
    enter({ name, from: a, to: b }) {
      if (a < to && b > from && isColorOrHighlightNode(name)) {
        found = true
        return false
      }
    },
  })
  return found
}

function hasInlineStyle(state: EditorState, targets: readonly BlockTarget[], key: StyleKey): boolean {
  let sawText = false
  for (const { container, span } of targets) {
    if (!container) return false
    const { root, scopeFrom, scopeTo } = findScope(state, container, span.from, span.to)
    const segments = decompose(state, root, scopeFrom, scopeTo, span.from, span.to)
    for (const seg of segments) {
      if (!seg.selected || seg.unstyleable || !seg.text.trim()) continue
      sawText = true
      if (!seg.styles[key]) return false
    }
  }
  return sawText
}

/** Active bold/italic/underline/strike formats across a selection that touches color or highlight spans. */
export function activeColorInlineFormats(state: EditorState): Set<InlineStyleFormat> {
  const targets = selectedTargets(state)
  const active = new Set<InlineStyleFormat>()
  if (!targets.length) return active
  for (const [kind, { key }] of Object.entries(INLINE_STYLES) as [
    InlineStyleFormat,
    { key: StyleKey; delimiters: Delimiters },
  ][]) {
    if (hasInlineStyle(state, targets, key)) active.add(kind)
  }
  return active
}

/** Toggles bold/italic/underline/strike cleanly across or inside color and highlight spans. */
export function inlineStyleWithColor(state: EditorState, kind: InlineStyleFormat): TransactionSpec {
  const { main } = state.selection
  if (titleAt(state, main.from) || titleAt(state, main.to)) return {}
  const targets = selectedTargets(state)
  if (!targets.length) return {}
  const { key, delimiters } = INLINE_STYLES[kind]
  const effective = hasInlineStyle(state, targets, key) ? null : delimiters
  return applyStyleToTargets(state, key, effective, targets)
}

/** Applies or clears an inline text color across the current selection. */
export function textColorFormat(state: EditorState, id: TextColorId, toggle = true): TransactionSpec {
  return applyLayer(state, 'text', id, id === 'default' ? null : textColorDelimiters(id), toggle)
}

/** Applies or clears an inline highlight color across the current selection. */
export function highlightColorFormat(
  state: EditorState,
  id: HighlightColorId,
  toggle = true,
): TransactionSpec {
  return applyLayer(state, 'highlight', id, id === 'none' ? null : highlightColorDelimiters(id), toggle)
}

/**
 * Cleanly removes an enclosing inline style (bold/italic/underline/strike) from a partial
 * sub-range when nested spans (such as color or highlight) would otherwise be crossed.
 */
export function splitInlineStyle(
  state: EditorState,
  outer: SyntaxNode,
  styleKey: Extract<StyleKey, 'strong' | 'emphasis' | 'underline' | 'strike'>,
  from: number,
  to: number,
): TransactionSpec | null {
  let crossed = false
  treeTo(state, outer.to).iterate({
    from: outer.from,
    to: outer.to,
    enter({ node }) {
      if (node.from === outer.from && node.to === outer.to) return
      if (!isSplittable(node.name)) return
      if ((node.from < from && from < node.to) || (node.from < to && to < node.to)) crossed = true
    },
  })
  if (!crossed) return null
  const container = enclosing(outer, (name) => isTextBlock(name) || name === 'TableCell')
  if (!container) return null
  const { root, scopeFrom, scopeTo } = findScope(state, container, outer.from, outer.to)
  const segments = decompose(state, root, scopeFrom, scopeTo, from, to)
  for (const seg of segments) {
    if (seg.selected) delete seg.styles[styleKey]
  }
  const result = serializeSegments(segments)
  const original = state.sliceDoc(scopeFrom, scopeTo)
  if (result.text === original) return {}
  const changes = state.changes({ from: scopeFrom, to: scopeTo, insert: result.text })
  return {
    changes,
    selection: EditorSelection.single(
      scopeFrom + (result.selStart ?? 0),
      scopeFrom + (result.selEnd ?? result.text.length),
    ),
  }
}
