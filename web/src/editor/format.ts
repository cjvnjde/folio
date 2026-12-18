import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { EditorSelection, type EditorState, type TransactionSpec } from '@codemirror/state'
import type { Format } from '../types'

const blocks = {
  text: '', h1: '# ', h2: '## ', h3: '### ', bullet: '- ', number: '1. ', task: '- [ ] ', quote: '> ',
}
const spans = {
  bold: ['StrongEmphasis', '**'],
  italic: ['Emphasis', '*'],
  underline: ['Underline', '<u>', '</u>'],
  strike: ['Strikethrough', '~~'],
  code: ['InlineCode', '`'],
  link: ['Link', '[', '](https://)'],
}

function blockFormat(state: EditorState, kind: keyof typeof blocks): TransactionSpec {
  const { doc } = state, { from, to } = state.selection.main
  const first = doc.lineAt(from).number, last = doc.lineAt(Math.max(from, to - 1)).number
  const edits = []
  for (let n = first; n <= last; ++n) {
    const line = doc.line(n)
    const prefix = /^([ \t]*)(?:(?:#{1,6}|>)[ \t]+|(?:(?:[-+*]|\d+[.)])[ \t]+)?\[[ xX]?\](?:[ \t]+|$)|(?:[-+*]|\d+[.)])[ \t]+)?/.exec(line.text)!
    const insert = kind === 'number' ? `${n - first + 1}. ` : blocks[kind]
    edits.push({ from: line.from + prefix[1].length, to: line.from + prefix[0].length, insert })
  }
  const changes = state.changes(edits)
  return { changes, selection: state.selection.map(changes, 1) }
}

function inlineFormat(state: EditorState, kind: keyof typeof spans): TransactionSpec {
  const { doc } = state
  let { from, to } = state.selection.main
  let [name, left, right = left] = spans[kind]
  const text = doc.sliceString(from, to)
  if (text.trim()) {
    from += text.length - text.trimStart().length
    to -= text.length - text.trimEnd().length
  }
  // Look at syntax, not adjacent asterisks: italic inside bold is not already italic.
  for (let node = syntaxTree(state).resolve(from, 1); ; ) {
    if (node.name === name && node.firstChild && node.lastChild) {
      const a = node.firstChild.to, b = node.lastChild.from
      if (kind === 'link' && to <= node.to) {
        const url = node.getChild('URL')
        if (url) return { selection: EditorSelection.single(url.from, url.to) }
      } else if ((a === from && b === to) || (node.from === from && node.to === to)) {
        return {
          changes: [{ from: node.from, to: a }, { from: b, to: node.to }],
          selection: EditorSelection.single(node.from, node.from + b - a),
        }
      }
    }
    if (!node.parent) break
    node = node.parent
  }
  if (kind === 'code' && text.includes('`')) {
    let width = 1
    for (const run of text.matchAll(/`+/g)) width = Math.max(width, run[0].length + 1)
    const delimiter = '`'.repeat(width)
    left = delimiter + ' '
    right = ' ' + delimiter
  }
  const start = from + left.length, end = to + left.length
  return {
    changes: [{ from, insert: left }, { from: to, insert: right }],
    selection: kind === 'link' && from !== to
      ? EditorSelection.single(end + 2, end + right.length - 1)
      : EditorSelection.single(start, end),
  }
}

export function formatSelection(state: EditorState, kind: Format): TransactionSpec {
  return {
    ...(kind in blocks
      ? blockFormat(state, kind as keyof typeof blocks)
      : inlineFormat(state, kind as keyof typeof spans)),
    annotations: isolateHistory.of('full'),
    userEvent: 'input.format',
    scrollIntoView: true,
  }
}
