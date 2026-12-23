import type { Passage, ProposedEdit, Thread } from '../api'
import type { Patch, SourceRange } from '../markdown/passages'
import type { AssistantProps } from './types'
import { anchor, matches } from '../markdown/passages'
import { sameRange } from './context'

/** What an answer did to the note, to show below it. */
export interface Change {
  applied: boolean
  /** None when only the size of a block changed. */
  edits?: Pick<Patch, 'quote' | 'replacement'>[]
  /** The request, to send it again if nothing was applied. */
  prompt: string
  passages?: Passage[]
}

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

/** Shows blocks in the sizes an answer asks for. The Markdown stays the same. */
export function resizeBlocks(
  { editor, vault }: AssistantProps,
  base: string,
  edits: ProposedEdit[],
  limits: Limits,
  thread?: Thread,
) {
  const sizes = edits.map(({ from, to, expected: quote, layout }) => {
    if (!layout || !quote || !matches(base, { from, to, quote }) || !within(from, to, limits))
      throw new Error('The layout request does not match the selected block.')
    return { from, to, quote, layout }
  })
  const anchored =
    !thread ||
    vault.doc?.threads.some((t) => t.id === thread.id && t.status === 'open' && sameRange(t, thread))
  if (!anchored || !editor.current?.applyLayout(base, sizes))
    throw new Error('Could not resize this block. Check the selection and try again.')
}

/** Edits the open note. Gives false when its text is no longer what the patches are for. */
export function applyChange(
  props: AssistantProps,
  id: string,
  base: string,
  patches: Patch[],
  source?: Thread,
) {
  const editor = props.editor.current
  const doc = props.vault.doc
  if (!editor || !doc || doc.id !== id || doc.deleted) return false
  if (!source) return editor.apply(base, patches)

  // Follow only a verified live anchor, not another copy of the original quote.
  const thread = doc.threads?.find((t) => t.id === source.id)
  const before = editor.getText()
  if (!thread || thread.status !== 'open' || thread.quote !== source.quote || !matches(before, thread))
    return false
  const offset = thread.from - source.from
  if (offset) patches = patches.map((p) => ({ ...p, from: p.from + offset, to: p.to + offset }))
  return editor.apply(before, patches, (mapped) => {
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
