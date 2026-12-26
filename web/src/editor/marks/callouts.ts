import type { EditorState, Text, TransactionSpec } from '@codemirror/state'
import { isolateHistory } from '@codemirror/commands'
import { enclosing } from '../../markdown/nodes'
import type { IconName } from '../parts/icons'
import { treeTo } from '../text/syntax'
import type { Span } from '../text/textChanges'

// How a callout can look. The names that other apps use for more of them take the
// closest look, and any other name looks like a note.
const icons = {
  note: 'info',
  tip: 'lightbulb',
  important: 'important',
  warning: 'warning',
  caution: 'caution',
} satisfies Record<string, IconName>
type Look = keyof typeof icons

const synonyms: [Look, RegExp][] = [
  ['tip', /^(?:tip|hint|success|check|done)$/i],
  ['important', /^(?:important|question|help|faq)$/i],
  ['warning', /^(?:warning|attention)$/i],
  ['caution', /^(?:caution|danger|error|fail|failure|missing|bug)$/i],
]

// The marker that turns a quote into a callout, at the start of its text.
export const calloutMark = /^\[!([\w-]+)\][ \t]*/

export function calloutStyle(name: string): { kind: Look; icon: IconName } {
  const kind = synonyms.find(([, names]) => names.test(name))?.[0] ?? 'note'
  return { kind, icon: icons[kind] }
}

/** The types to choose from. In the note they are written in capitals. */
export type CalloutType = 'note' | 'tip' | 'important' | 'warning' | 'error'
export const calloutTypes: { type: CalloutType; label: string; aliases?: string }[] = [
  { type: 'note', label: 'Note', aliases: 'info' },
  { type: 'tip', label: 'Tip', aliases: 'hint' },
  { type: 'important', label: 'Important' },
  { type: 'warning', label: 'Warning', aliases: 'attention' },
  { type: 'error', label: 'Error', aliases: 'caution danger' },
]
export const isCalloutType = (name: string): name is CalloutType =>
  calloutTypes.some(({ type }) => type === name)

/** A callout in the note. Its first line is `> [!NOTE] Title`, often without a title. */
export interface Callout extends Span {
  name: string
  /** Where the marker starts and ends, without the space after it. */
  mark: Span
  /** The title. It is empty at the end of the line when the name stands in for it. */
  title: Span
}

/** Reads a quote as a callout. */
export function readCallout(doc: Text, { from, to }: Span): Callout | null {
  const line = doc.lineAt(from)
  const text = line.text.slice(from - line.from)
  const start = /^>[ \t]{0,4}(?=\[)/.exec(text)?.[0].length
  const found = start && calloutMark.exec(text.slice(start))
  if (!found) return null
  const mark = { from: from + start, to: from + start + found[0].trimEnd().length }
  return { from, to, name: found[1], mark, title: { from: mark.from + found[0].length, to: line.to } }
}

/** The callout that holds a position, unless that is in another quote inside of it. */
export function calloutAt(state: EditorState, pos: number) {
  const tree = treeTo(state, Math.min(state.doc.length, pos + 1))
  for (const side of [-1, 1] as const) {
    const quote = enclosing(tree.resolveInner(pos, side), (name) => name === 'Blockquote')
    if (quote) return readCallout(state.doc, quote)
  }
  return null
}

/** The callout whose title holds a position. */
export function calloutTitleAt(state: EditorState, pos: number) {
  const callout = calloutAt(state, pos)
  return callout && pos >= callout.from && pos <= callout.title.to ? callout : null
}

/** Changes the type of a callout. A title of its own stays. */
export function setCalloutType({ name, mark }: Callout, type: CalloutType): TransactionSpec | null {
  if (name.toLowerCase() === type) return null
  return {
    changes: { from: mark.from + 2, to: mark.to - 1, insert: type.toUpperCase() },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.format',
  }
}
