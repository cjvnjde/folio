import type { Text } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { blockNames } from './presentation'

const page = /^html-embed(?:[ \t]+table=(previous|[1-9]\d{0,5}))?$/i

/** The fences around a block of code, and what is drawn in its place, if it isn't shown as code. */
export function readFence(doc: Text, node: SyntaxNode) {
  const head = doc.lineAt(node.from),
    close = node.getChildren('CodeMark')[1],
    info = node.getChild('CodeInfo')
  const tail = close && doc.lineAt(close.from)
  const description = info ? doc.sliceString(info.from, info.to).trim() : ''
  const language = description.split(/\s/, 1)[0]
  const alone = head.from === node.from,
    root = node.parent?.name === 'Document'
  const html = root ? page.exec(description) : null
  const settings = alone && root ? blockNames.get(description) : undefined
  const diagram = alone && /^mermaid$/i.test(language)
  const kind = settings ?? (html ? ('interactive' as const) : diagram ? ('mermaid' as const) : null)
  return {
    head,
    // Missing while the end of the code isn't written yet, and then it is always shown as code.
    close,
    tail,
    language,
    drawn: tail ? kind : null,
    // The table that interactive HTML gets its data from.
    table: html?.[1],
  }
}
