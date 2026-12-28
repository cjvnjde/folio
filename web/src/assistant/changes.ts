import type { ProposedEdit, Thread } from '../api'
import type { Patch, SourceRange } from '../markdown/passages'
import type { AssistantProps } from './types'
import type { LayoutEdit } from '../editor/types'
import { anchor, matches } from '../markdown/passages'
import { samePart } from './parts'

/** The passages an answer may change. Without any it is the whole note. */
type Limits = SourceRange[] | undefined

const within = (from: number, to: number, limits: Limits) =>
  !limits || limits.some((r) => r.from <= from && r.to >= to)

/** Turns proposed edits into patches. Fails unless every one fits the text it was made for. */
export function validate(base: string, edits: ProposedEdit[], limits?: Limits): Patch[] {
  const patches: Patch[] = []
  let end = 0
  for (const { from, to, expected: quote, replacement } of edits.toSorted((a, b) => a.from - b.from)) {
    const patch = { from, to, quote, replacement }
    if (
      from < end ||
      !within(from, to, limits) ||
      !matches(base, patch) ||
      typeof replacement !== 'string' ||
      /[\uD800-\uDFFF]/u.test(replacement)
    ) {
      throw new Error('The proposed changes do not match the requested passage.')
    }
    if (quote !== replacement) patches.push(patch)
    end = to
  }
  return patches
}

type Replaced = Pick<ProposedEdit, 'from' | 'to' | 'replacement'>
type Span = Pick<SourceRange, 'from' | 'to'>

/** A passage of a text with the edits in it. Without one, the whole text. */
export const edited = (text: string, edits: Replaced[], { from, to }: Span = { from: 0, to: text.length }) =>
  edits
    .toSorted((a, b) => a.from - b.from)
    .reduceRight(
      (passage, edit) =>
        passage.slice(0, edit.from - from) + edit.replacement + passage.slice(edit.to - from),
      text.slice(from, to),
    )

/** Where a passage is after edits, with what was put at its ends. */
export function follow({ from, to }: Span, edits: Replaced[]): Span {
  let start = from,
    end = to
  for (const edit of edits) {
    const grown = edit.replacement.length - (edit.to - edit.from)
    if (edit.from < from && edit.to <= from) start += grown
    if (edit.to <= to) end += grown
  }
  return { from: start, to: end }
}

/** The new sizes of an answer. Fails unless each is for a block of the text with the patches in it. */
export function validateSizes(
  base: string,
  patches: Patch[],
  edits: ProposedEdit[],
  limits: Limits,
): LayoutEdit[] {
  const text = edited(base, patches)
  const allowed = limits?.map((range) => ({ ...range, ...follow(range, patches) }))
  return edits.map(({ from, to, expected: quote, layout }) => {
    if (!layout || !quote || !matches(text, { from, to, quote }) || !within(from, to, allowed))
      throw new Error('The layout request does not match the selected block.')
    return { from, to, quote, layout }
  })
}

/** Shows blocks in the sizes an answer asks for. The Markdown stays the same. */
export function resizeBlocks({ editor, vault }: AssistantProps, sizes: LayoutEdit[], thread?: Thread) {
  const anchored =
    !thread ||
    vault.doc?.threads.some((t) => t.id === thread.id && t.status === 'open' && samePart(t, thread))
  if (!anchored || !editor.current?.applyLayout(sizes))
    throw new Error('Could not resize this block. Check the selection and try again.')
}

/**
 * Edits the open note, and gives blocks another size in the same step. Gives false when its text is
 * no longer what the patches are for. Fails when a size doesn't fit, before anything changes.
 */
export function applyChange(
  props: AssistantProps,
  id: string,
  base: string,
  patches: Patch[],
  source?: Thread,
  sizes: LayoutEdit[] = [],
) {
  const editor = props.editor.current
  const doc = props.vault.doc
  if (!editor || !doc || doc.id !== id || doc.deleted) return false
  if (!source) return editor.apply(base, patches, sizes)

  // Follow only a verified live anchor, not another copy of the original quote.
  const thread = doc.threads?.find((t) => t.id === source.id)
  const before = editor.getText()
  if (!thread || thread.status !== 'open' || thread.quote !== source.quote || !matches(before, thread))
    return false
  const offset = thread.from - source.from
  const moved = <T extends Span>(range: T) => ({ ...range, from: range.from + offset, to: range.to + offset })
  return editor.apply(before, patches.map(moved), sizes.map(moved), (mapped) => {
    const after = editor.getText()
    const updated = retarget(thread, before, after, mapped)
    if (updated) {
      const next = {
        ...thread,
        ...anchor({ ...doc, text: after }, updated),
        status: 'open' as const,
        updatedAt: new Date().toISOString(),
      }
      void props.vault.thread(next).catch((error) => props.onError(error.message))
    }
  })
}

function retarget(thread: Thread, before: string, after: string, mapped: Patch[]): SourceRange | undefined {
  if (mapped.some((p) => p.from < thread.from || p.to > thread.to)) return
  const from = thread.from
  const to = thread.to + after.length - before.length
  if (to > from) return { from, to, quote: after.slice(from, to) }
}
