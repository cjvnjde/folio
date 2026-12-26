import { presentableDiff } from '@codemirror/merge'
import { diffLines } from 'diff'
import type { TextChange } from '../api'

/** A piece of a changed passage. Without a kind it is in both texts. */
export interface Part {
  text: string
  kind?: 'removed' | 'added'
}

// How much of a long stretch that stays the same shows next to a change.
const NEAR = 60
// How many differences to look for. Without a limit, two long texts with little in common
// take seconds, and nobody reads so many marks.
const MOST = 500

/**
 * What to show of a change: a passage for each group of lines that differ, with the words
 * marked that do. Lines that stay the same are left out, and so is new spacing alone.
 */
export function passagesOf({ before, after }: TextChange): Part[][] {
  const found: { removed: string; added: string }[] = []
  let open = false
  const lines = diffLines(before + '\n', after + '\n', { maxEditLength: MOST })
  if (!lines) found.push({ removed: before, added: after })
  for (const { value, removed, added } of lines ?? []) {
    if (!removed && !added) {
      open = false
      continue
    }
    if (!open) found.push({ removed: '', added: '' })
    open = true
    found.at(-1)![removed ? 'removed' : 'added'] += value
  }
  return found
    .map(({ removed, added }) => partsOf(trimLines(removed), trimLines(added)))
    .filter((parts) => parts.some(({ kind }) => kind))
}

const trimLines = (text: string) => text.replace(/^(?:[ \t]*\n)+|\s+$/g, '')

function partsOf(removed: string, added: string): Part[] {
  const parts: Part[] = []
  const add = (text: string, kind?: Part['kind']) => text && parts.push({ text, kind })
  let at = 0
  for (const { fromA, toA, fromB, toB } of presentableDiff(removed, added, { scanLimit: MOST })) {
    add(removed.slice(at, fromA))
    add(removed.slice(fromA, toA), 'removed')
    add(added.slice(fromB, toB), 'added')
    at = toA
  }
  add(removed.slice(at))
  // Too little is left of the old text to read both in one.
  if (!parts.some(({ text, kind }) => !kind && /[\p{L}\p{N}]/u.test(text)))
    return [
      ...(removed ? [{ text: removed, kind: 'removed' as const }] : []),
      ...(added ? [{ text: added, kind: 'added' as const }] : []),
    ]
  return parts.map((part, i) => (part.kind ? part : { text: near(part.text, i > 0, i < parts.length - 1) }))
}

/** Text that stays the same, with only the words next to a change if it is long. */
function near(text: string, afterChange: boolean, beforeChange: boolean) {
  const start = afterChange ? text.slice(0, NEAR).replace(/\S*$/, '') : ''
  const end = beforeChange ? text.slice(-NEAR).replace(/^\S*/, '') : ''
  return start.length + end.length + NEAR < text.length ? `${start}…${end}` : text
}
