import type { Text } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'

// The marker that turns a quote into a callout, at the start of its text.
export const calloutMark = /^\[!([\w-]+)\][ \t]*/

/** Where the text of a quote starts, if it has the marker of a callout there. */
export function calloutStart(doc: Text, from: number) {
  const text = doc.sliceString(from, doc.lineAt(from).to)
  const start = /^>[ \t]{0,4}(?=\[)/.exec(text)?.[0].length
  return start && calloutMark.test(text.slice(start)) ? from + start : null
}

export const isCallout = (doc: Text, { name, from }: SyntaxNode) =>
  name === 'Blockquote' && calloutStart(doc, from) !== null
