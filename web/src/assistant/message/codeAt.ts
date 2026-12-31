import type { Tree } from '@lezer/common'

/** The kind of code that a place in some Markdown is in, if any. */
export function codeAt(tree: Tree, pos: number) {
  for (let node = tree.resolve(pos, -1); ;) {
    if (node.name === 'InlineCode') return pos < node.to ? 'inline' : null
    if (node.name === 'CodeBlock') return 'indented'
    if (node.name === 'FencedCode') {
      const end = node.lastChild
      return end?.name === 'CodeMark' && end.from > node.from && pos >= end.to ? null : 'fence'
    }
    if (!node.parent) return null
    node = node.parent
  }
}
