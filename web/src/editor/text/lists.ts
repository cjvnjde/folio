import { countColumn, type Text } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import { mediaLine } from '../../markdown/grammar'
import { enclosing, isOwnBlock } from '../../markdown/nodes'
import type { Span } from './textChanges'

// Live Preview draws list indentation in fixed Markdown columns, this many em
// wide, so nested items, continuation lines and media line up with their item's
// text.
export const COLUMN = 0.75

/** What starts a line of a list, a quote or a heading, with the space that belongs to it. */
export const lineMarkers = /^[ \t>]*(?:(?:[-+*]|\d{1,9}[.)]|#{1,6})[ \t]+(?:\[[ xX]?\][ \t]+)?)?/

// The same without a heading, which is text of its own.
const itemMarkers = /^[ \t>]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?(?:\[[ xX]?\][ \t]+)?/

/** Whether text in front of something only marks the quotes and the list item that it is in. */
export const isMarkers = (text: string) => itemMarkers.exec(text)![0].length === text.length

/** The marks of the quotes around a line, with the space that belongs to each. */
export const quoteMarks = (text: string) => /^(?:[ \t]*>[ \t]?)*/.exec(text)![0]

/** The pictures on the line of a position, if nothing else is there but the marks in front of them. */
export function picturesAlone(tree: Tree, doc: Text, pos: number): Span | null {
  const line = doc.lineAt(pos)
  const start = itemMarkers.exec(line.text)![0].length
  if (!mediaLine.test(line.text.slice(start))) return null
  // In code it is text.
  const around = enclosing(tree.resolveInner(line.from + start, 1), isOwnBlock)
  if (around && around.name !== 'HTMLBlock') return null
  return { from: line.from + start, to: line.from + line.text.trimEnd().length }
}

// The column where a list item's own content starts, as CommonMark counts it.
export function itemColumn(doc: Text, item: SyntaxNode) {
  const line = doc.lineAt(item.from)
  const offset = item.from - line.from
  const mark = /^[ \t]*(?:[-+*]|\d{1,9}[.)])/.exec(line.text.slice(offset))
  if (!mark) return 0
  const end = offset + mark[0].length
  const space = /^[ \t]*/.exec(line.text.slice(end))![0].length
  const markEnd = countColumn(line.text, 4, end)
  const gap = countColumn(line.text, 4, end + space) - markEnd
  return markEnd + (gap < 1 || gap > 4 || end + space === line.length ? 1 : gap)
}

// The list item whose text holds a node, unless a block in between has its own.
export function innerItem(node: SyntaxNode | null) {
  const found = enclosing(node, (name) => name === 'ListItem' || name === 'Blockquote' || isOwnBlock(name))
  return found?.name === 'ListItem' ? found : null
}

// The content column of the list item that holds pos, or 0 outside lists.
export function listColumn(tree: Tree, doc: Text, pos: number) {
  const item = innerItem(tree.resolve(pos, 1))
  if (!item) return 0
  const line = doc.lineAt(item.from)
  return /^[ \t]*$/.test(doc.sliceString(line.from, item.from)) ? itemColumn(doc, item) : 0
}
