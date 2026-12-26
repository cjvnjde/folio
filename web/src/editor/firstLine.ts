import { isolateHistory } from '@codemirror/commands'
import type { EditorState, TransactionSpec } from '@codemirror/state'
import { bodyStart } from '../markdown/properties'
import { buffer, BufferText } from './text/buffer'

// A caret in the YAML header would reveal it and write into it, so a note
// opens with the caret on its first line of text.
export function caretAtOpen(text: string) {
  const start = bodyStart(text)
  const blank = start ? /^(?:[^\S\r\n]*(?:\r\n?|\n))*/.exec(text.slice(start))![0].length : 0
  return new BufferText(text).cm(start + blank)
}

// An empty line above the text, for the caret that comes from the title.
// Properties stay first: the line goes right after them.
export function newFirstLine(state: EditorState): TransactionSpec {
  const { doc, lineBreak } = state,
    { text } = state.field(buffer)
  const header = state.field(buffer).cm(bodyStart(text))
  // A note that ends with its header has no line for text yet.
  const missing = header > 0 && header === doc.length
  const at = header && !missing ? header + 1 : header
  // An empty page needs no new line, only the caret.
  const empty = !missing && !doc.sliceString(at).trim()
  return {
    changes: empty ? undefined : { from: at, insert: lineBreak },
    selection: { anchor: missing ? at + 1 : at },
    scrollIntoView: true,
    // Not plain input: that would move the line break past a hidden
    // list or heading marker on the first line.
    userEvent: 'input.title',
    annotations: isolateHistory.of('full'),
  }
}
