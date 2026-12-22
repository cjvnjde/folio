import type { IconName } from './icons'

// GitHub's five kinds of callouts. The names that other apps use for more of
// them take the closest one, and any other name looks like a note.
const icons = {
  note: 'info',
  tip: 'lightbulb',
  important: 'important',
  warning: 'warning',
  caution: 'caution',
} satisfies Record<string, IconName>
type Kind = keyof typeof icons

const synonyms: [Kind, RegExp][] = [
  ['tip', /^(?:tip|hint|success|check|done)$/i],
  ['important', /^(?:important|question|help|faq)$/i],
  ['warning', /^(?:warning|attention)$/i],
  ['caution', /^(?:caution|danger|error|fail|failure|missing|bug)$/i],
]

// The marker that turns a quote into a callout, at the start of its text.
export const calloutMark = /^\[!([\w-]+)\][ \t]*/

export function calloutStyle(name: string): { kind: Kind; icon: IconName } {
  const kind = synonyms.find(([, names]) => names.test(name))?.[0] ?? 'note'
  return { kind, icon: icons[kind] }
}
