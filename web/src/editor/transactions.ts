import { Annotation, type Transaction, type TransactionSpec } from '@codemirror/state'

// What a transaction filter gives back: the edit itself, another one in its
// place, the edit with more changes after it, or nothing.
export type Filtered = Transaction | TransactionSpec | readonly TransactionSpec[]

// The change of a transaction that edits the note in one place only.
export function singleChange({ changes }: Transaction) {
  const found: { from: number; to: number; insert: string }[] = []
  changes.iterChanges((from, to, _fromB, _toB, text) => found.push({ from, to, insert: text.toString() }))
  return found.length === 1 ? found[0] : null
}

// How much of the text that an edit writes is markup that has to stay, before and
// after what the user typed. An edit that takes the end of a bold phrase away
// writes a new one, for example.
export const ownMarkup = Annotation.define<{ before: number; after: number }>()
