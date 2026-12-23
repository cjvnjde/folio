import type { Text } from '@codemirror/state'
import { IterMode, type SyntaxNode, type Tree } from '@lezer/common'

// Markdown ignores the case of a label and how its words are spaced.
const normal = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase()

const targets = new WeakMap<Tree, Map<string, string>>()

function readTargets(tree: Tree, doc: Text) {
  const found = new Map<string, string>()
  const text = ({ from, to }: SyntaxNode) => doc.sliceString(from, to)
  tree.iterate({
    mode: IterMode.IgnoreMounts,
    enter({ name, type, node }) {
      if (name === 'LinkReference') {
        const key = node.getChild('LinkLabel'),
          url = node.getChild('URL')
        const label = key && normal(text(key).slice(1, -1))
        if (label && url && !found.has(label)) found.set(label, text(url))
      }
      return type.is('Block') || /^(?:Document|Blockquote|BulletList|OrderedList|ListItem)$/.test(name)
    },
  })
  return found
}

// Where a link such as [text][label] leads: the address of the first
// "[label]: address" in the note.
export function referenceTarget(tree: Tree, doc: Text, label: string) {
  let found = targets.get(tree)
  if (!found) targets.set(tree, (found = readTargets(tree, doc)))
  return found.get(normal(label))
}

// Where the text of a footnote such as [^1] starts, or null if it has none.
export function footnoteStart(tree: Tree, doc: Text, mark: string) {
  const escaped = mark.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
  for (const found of doc.toString().matchAll(new RegExp(`^([ \\t>]*)${escaped}:`, 'gm'))) {
    const at = found.index + found[1].length
    let node: SyntaxNode | null = tree.resolveInner(at, 1)
    while (node && !/^(?:FencedCode|CodeBlock|FrameCode|HTMLBlock|FrameBlock|CommentBlock)$/.test(node.name))
      node = node.parent
    if (!node) return at
  }
  return null
}
