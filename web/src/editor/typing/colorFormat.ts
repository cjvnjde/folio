import { EditorSelection, type ChangeSpec, type EditorState, type TransactionSpec } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { mediaLine } from '../../markdown/grammar'
import { enclosing, isOwnBlock, isRaw, isTextBlock } from '../../markdown/nodes'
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
      next && next.guard !== 'prefix' && next.guard.from === from && to <= next.guard.end;
      next = edge(live.hidden, from, true)
    )
      from = next.to
    for (
      let prev = edge(live.hidden, to, false);
      prev && prev.guard !== 'prefix' && prev.guard.to === to && from >= prev.guard.start;
      prev = edge(live.hidden, to, false)
    )
      to = prev.from
  }
  return { from, to }
}

const isLayer = (layer: Layer, name: string) =>
  layer === 'text' ? name === 'TextColor' : name === 'Highlight' || name === 'HighlightColor'

// Keep other inline spans (bold, links, code) whole so tags never cross them,
// while letting same-layer color/highlight spans split cleanly.
function wholeForLayer(block: SyntaxNode, layer: Layer, { from, to }: Span): Span {
  for (let node = block.childAfter(from); node && node.from < to; node = node.nextSibling) {
    if (from <= node.from && node.to <= to) continue
    const { name, firstChild, lastChild } = node
    if (isLayer(layer, name)) continue
    const marked = firstChild && lastChild && !isRaw(name)
    if (marked && firstChild.to <= from && to <= lastChild.from)
      return wholeForLayer(node, layer, { from, to })
    from = Math.min(from, node.from)
    to = Math.max(to, node.to)
  }
  return { from, to }
}

function selectedSpans(state: EditorState, layer: Layer): Span[] {
  const { from, to } = selectedRange(state)
  const texts: Span[] = []
  const add = (block: SyntaxNode | null, a: number, b: number) => {
    const text = state.sliceDoc(a, b)
    const start = /^(?:[^\S\n]*\n[\s>]*)?\s*/.exec(text)![0].length
    const end = /\s*(?:\n[\s>]*)?$/.exec(text)!.index
    if (start >= end) return
    const trimmed = { from: a + start, to: a + end }
    texts.push(block ? wholeForLayer(block, layer, trimmed) : trimmed)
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
  if (blocks) return texts
  add(null, from, to)
  return texts.flatMap((span) => {
    const node = treeTo(state, span.to).resolveInner(span.from, 1)
    const cell = enclosing(node, (name) => name === 'TableCell')
    if (cell && span.to <= cell.to) return wholeForLayer(cell, layer, span)
    const block = enclosing(node, hasOwnLines)
    const inside =
      !block || (block.from < span.from && span.to < block.to && !/^(?:Table|Frontmatter)$/.test(block.name))
    return inside ? span : []
  })
}

function colorOfNode(state: EditorState, layer: Layer, node: SyntaxNode): string | null {
  if (!node.firstChild || !node.lastChild) return null
  if (layer === 'highlight' && node.name === 'Highlight') return 'yellow'
  const open = state.sliceDoc(node.firstChild.from, node.firstChild.to)
  if (layer === 'text') {
    const hex = matchColorSpanOpen(open)?.color
    return hex ? (textColorId(hex) ?? hex) : null
  }
  const hex = matchHighlightMarkOpen(open)?.color
  return hex ? (highlightColorId(hex) ?? hex) : null
}

function enclosingLayer(state: EditorState, layer: Layer, from: number, to: number): SyntaxNode | null {
  const live = state.facet(formatting)
  for (let node: SyntaxNode | null = treeTo(state, to).resolve(from, 1); node; node = node.parent) {
    const { name, firstChild, lastChild } = node
    if (
      isLayer(layer, name) &&
      firstChild &&
      lastChild &&
      (live || from <= firstChild.to || (from >= firstChild.to && to <= lastChild.from)) &&
      node.from <= from &&
      to <= node.to
    )
      return node
  }
  return null
}

function layerValueForSpan(state: EditorState, layer: Layer, { from, to }: Span): string | null {
  const outer = enclosingLayer(state, layer, from, to)
  const outerColor = outer ? colorOfNode(state, layer, outer) : ''
  // Check whether any inner node of the same layer introduces a different color within [from, to].
  let mixed = false
  if (from < to) {
    treeTo(state, to).iterate({
      from,
      to,
      enter({ node }) {
        if (!isLayer(layer, node.name)) return
        if (outer && node.from === outer.from && node.to === outer.to) return
        if (node.to <= from || node.from >= to) return
        const inner = colorOfNode(state, layer, node)
        if (inner !== outerColor) mixed = true
      },
    })
  }
  return mixed ? null : outerColor
}

/** Active text color and highlight color across the current selection (or caret). */
export function activeColors(state: EditorState): ActiveColors {
  const read = (layer: Layer): string | null => {
    const spans = selectedSpans(state, layer)
    const targets = spans.length ? spans : [selectedRange(state)]
    let found: string | null | undefined
    for (const span of targets) {
      const val = layerValueForSpan(state, layer, span)
      if (val === null) return null
      if (found === undefined) found = val
      else if (found !== val) return null
    }
    return found ?? ''
  }
  return { text: read('text'), highlight: read('highlight') }
}

function applyLayerToSpan(
  state: EditorState,
  layer: Layer,
  delimiters: [string, string] | null,
  span: Span,
): TransactionSpec {
  const { doc } = state
  const live = state.facet(formatting)
  let { from, to } = span
  const [newOpen, newClose] = delimiters ?? ['', '']
  const clearing = !delimiters

  // Check if an existing same-layer node encloses [from, to].
  const outer = enclosingLayer(state, layer, from, to)
  if (outer?.firstChild && outer.lastChild) {
    const a = outer.firstChild.to
    const b = outer.lastChild.from
    if (live && from < to) {
      while (from > a && to < b) {
        const opening = edge(live.hidden, from, false)?.guard
        if (!opening || opening === 'prefix' || opening.start !== from || opening.end !== to) break
        from = opening.from
        to = opening.to
      }
    }
    const innerMarks: ChangeSpec[] = []
    treeTo(state, b).iterate({
      from: a,
      to: b,
      enter({ node }) {
        if (!isLayer(layer, node.name) || (node.from === outer.from && node.to === outer.to)) return
        if (!node.firstChild || !node.lastChild) return
        innerMarks.push(
          { from: node.from, to: node.firstChild.to },
          { from: node.lastChild.from, to: node.to },
        )
      },
    })

    // Collapsed caret inside an existing colored/highlighted span: unwrap or recolor the whole span.
    if (from === to) {
      if (clearing) {
        const set = state.changes([{ from: outer.from, to: a }, ...innerMarks, { from: b, to: outer.to }])
        return { changes: set, selection: { anchor: set.mapPos(from, -1) } }
      }
      const set = state.changes([
        { from: outer.from, to: a, insert: newOpen },
        ...innerMarks,
        { from: b, to: outer.to, insert: newClose },
      ])
      return { changes: set, selection: { anchor: set.mapPos(from, 1) } }
    }

    // Entire enclosing node is selected: unwrap or swap delimiters in place.
    if (outer.from <= from && from <= a && b <= to && to <= outer.to) {
      const set = state.changes([
        { from: outer.from, to: a, insert: newOpen },
        ...innerMarks,
        { from: b, to: outer.to, insert: newClose },
      ])
      return {
        changes: set,
        selection: EditorSelection.single(set.mapPos(a, 1), set.mapPos(b, -1)),
      }
    }

    // Partial selection inside the enclosing node: split around [from, to].
    if (a <= from && to <= b) {
      const before = doc.sliceString(a, from)
      const after = doc.sliceString(to, b)
      const open = doc.sliceString(outer.from, a)
      const close = doc.sliceString(b, outer.to)
      const keepBefore = before.trimEnd().length
      const keepAfter = after.trimStart().length
      const changes: ChangeSpec[] = [
        keepBefore ? { from: a + keepBefore, insert: close } : { from: outer.from, to: a },
        ...innerMarks,
        ...(clearing
          ? []
          : [
              { from, insert: newOpen },
              { from: to, insert: newClose },
            ]),
        keepAfter ? { from: b - keepAfter, insert: open } : { from: b, to: outer.to },
      ]
      const set = state.changes(changes)
      return {
        changes: set,
        selection: EditorSelection.single(set.mapPos(from, 1), set.mapPos(to, -1)),
      }
    }
  }

  // Collapsed caret outside any same-layer span.
  if (from === to) {
    if (clearing) return {}
    return {
      changes: { from, insert: newOpen + newClose },
      selection: EditorSelection.single(from + newOpen.length),
    }
  }

  // Selection not enclosed by one same-layer node: cleanly handle crossing/nested same-layer spans
  // and merge adjacent identical delimiters.
  const changes: ChangeSpec[] = []
  const afterClose: ChangeSpec[] = []
  let first = newOpen
  let last = newClose

  treeTo(state, to).iterate({
    from: Math.max(0, from - 1),
    to: Math.min(doc.length, to + 1),
    enter({ node }) {
      if (!isLayer(layer, node.name) || !node.firstChild || !node.lastChild) return
      const a = node.firstChild.to
      const b = node.lastChild.from
      const open = doc.sliceString(node.from, a)
      const close = doc.sliceString(b, node.to)

      // Immediately adjacent on the left with identical delimiters: merge.
      if (!clearing && node.to === from && open === newOpen && close === newClose) {
        changes.push({ from: b, to: node.to })
        first = ''
        return false
      }
      // Immediately adjacent on the right with identical delimiters: merge.
      if (!clearing && node.from === to && open === newOpen && close === newClose) {
        changes.push({ from: node.from, to: a })
        last = ''
        return false
      }
      // Strictly inside [from, to]: strip redundant nested marks.
      if (node.from >= from && node.to <= to) {
        changes.push({ from: node.from, to: a }, { from: b, to: node.to })
        return false
      }
      // Crosses left boundary: node.from < from < node.to <= to.
      if (node.from < from && from < node.to && node.to <= to) {
        const before = doc.sliceString(a, Math.min(from, b))
        const keepBefore = before.trimEnd().length
        changes.push(keepBefore ? { from: a + keepBefore, insert: close } : { from: node.from, to: a }, {
          from: b,
          to: node.to,
        })
        return false
      }
      // Crosses right boundary: from <= node.from < to < node.to.
      if (from <= node.from && node.from < to && to < node.to) {
        const after = doc.sliceString(Math.max(to, a), b)
        const keepAfter = after.trimStart().length
        changes.push({ from: node.from, to: a })
        if (keepAfter) afterClose.push({ from: b - keepAfter, insert: open })
        else changes.push({ from: b, to: node.to })
        return false
      }
    },
  })

  if (!clearing) {
    if (first) changes.push({ from, insert: first })
    if (last) changes.push({ from: to, insert: last })
  }
  changes.push(...afterClose)
  if (!changes.length) return {}
  const set = state.changes(changes)
  return {
    changes: set,
    selection: EditorSelection.single(set.mapPos(from, 1), set.mapPos(to, -1)),
  }
}

function applyLayer(
  state: EditorState,
  layer: Layer,
  targetId: string,
  delimiters: [string, string] | null,
  toggle: boolean,
): TransactionSpec {
  const { main } = state.selection
  if (titleAt(state, main.from) || titleAt(state, main.to)) return {}
  const spans = selectedSpans(state, layer)
  if (state.facet(formatting) && !spans.length && !main.empty) return {}

  const current = activeColors(state)[layer]
  const effective = toggle && delimiters && current === targetId ? null : delimiters

  if (spans.length < 2) return applyLayerToSpan(state, layer, effective, spans[0] ?? selectedRange(state))

  const specs = spans.map((span) => applyLayerToSpan(state, layer, effective, span).changes ?? [])
  const changes = state.changes(specs)
  if (changes.empty) return {}
  const [{ from }] = spans
  const { to } = spans.at(-1)!
  return {
    changes,
    selection: EditorSelection.single(changes.mapPos(from, 1), changes.mapPos(to, -1)),
  }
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
