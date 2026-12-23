import { countColumn, type Text } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'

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
  for (; node; node = node.parent) {
    if (node.name === 'ListItem') return node
    if (
      /^(?:Blockquote|FencedCode|CodeBlock|HTMLBlock|Table|FrameBlock|FrameCode|DisplayMath)$/.test(node.name)
    )
      return null
  }
  return null
}

// The content column of the list item that holds pos, or 0 outside lists.
export function listColumn(tree: Tree, doc: Text, pos: number) {
  const item = innerItem(tree.resolve(pos, 1))
  if (!item) return 0
  const line = doc.lineAt(item.from)
  return /^[ \t]*$/.test(doc.sliceString(line.from, item.from)) ? itemColumn(doc, item) : 0
}
