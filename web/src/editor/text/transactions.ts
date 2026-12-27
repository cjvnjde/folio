import { Annotation, type ChangeSet, type Transaction, type TransactionSpec } from '@codemirror/state'

// What a transaction filter gives back: the edit itself, another one in its
// place, the edit with more changes after it, or nothing.
export type Filtered = Transaction | TransactionSpec | readonly TransactionSpec[]

export interface Edit {
  from: number
  to: number
  insert: string
}
// What was changed: a transaction, or several in one.
interface Changed {
  changes: ChangeSet
}
function edits({ changes }: Changed) {
  const found: Edit[] = []
  changes.iterChanges((from, to, _fromB, _toB, text) => found.push({ from, to, insert: text.toString() }))
  return found
}

// The change of a transaction that edits the note in one place only.
export function singleChange(tr: Changed) {
  const found = edits(tr)
  return found.length === 1 ? found[0] : null
}

// The same, with the blank lines that separateBlocks added elsewhere, also in a quote.
export function changeWithGaps(tr: Changed): { change: Edit; gaps: Edit[] } | null {
  const found = edits(tr)
  const isGap = ({ from, to, insert }: Edit) => from === to && /^(?:[ \t>]*\n)+$/.test(insert)
  const [change, ...others] = found.length === 1 ? found : found.filter((edit) => !isGap(edit))
  return change && !others.length ? { change, gaps: found.filter((edit) => edit !== change) } : null
}

// How much of the text that an edit writes is markup that has to stay, before and
// after what the user typed. An edit that takes the end of a bold phrase away
// writes a new one, for example.
export const ownMarkup = Annotation.define<{ before: number; after: number }>()
