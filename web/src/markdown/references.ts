import type { Text } from '@codemirror/state'
import { IterMode, type SyntaxNode, type Tree } from '@lezer/common'
import { linkUrl } from './nodes'

/** What the tree was made from: the text of an editor, or a string. */
type Source = Pick<Text, 'sliceString'>

// Markdown ignores the case of a label and how its words are spaced.
const normal = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase()

const targets = new WeakMap<Tree, Map<string, string>>()

function readTargets(tree: Tree, doc: Source) {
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
function referenceTarget(tree: Tree, doc: Source, label: string) {
  let found = targets.get(tree)
  if (!found) targets.set(tree, (found = readTargets(tree, doc)))
  return found.get(normal(label))
}

/** The address of a link or a picture: its own, or that of the label it names. Brackets alone have none. */
export function linkAddress(tree: Tree, doc: Source, link: SyntaxNode) {
  const url = linkUrl(link)
  if (url) return doc.sliceString(url.from, url.to)
  const [start, end] = link.getChildren('LinkMark')
  if (!end) return
  const key = link.getChild('LinkLabel')
  const label = key && doc.sliceString(key.from + 1, key.to - 1)
  return referenceTarget(tree, doc, label || doc.sliceString(start.to, end.from))
}
