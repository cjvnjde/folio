import type { Passage, ProposedEdit, Thread } from '../api'
import type { Patch, SourceRange } from '../markdown/passages'
import type { AssistantProps } from './types'
import { anchor, matches } from '../markdown/passages'

export type Edit = ProposedEdit
export interface Change {
  applied: boolean
  edits?: Pick<Patch, 'quote' | 'replacement'>[]
  prompt: string
  passages?: Passage[]
}

export function within(from: number, to: number, selection?: SourceRange | SourceRange[]) {
  if (!selection) return true
  const ranges = Array.isArray(selection) ? selection : [selection]
  return ranges.some((r) => r.from <= from && r.to >= to)
}

export function validate(base: string, edits: Edit[], selection?: SourceRange | SourceRange[]): Patch[] {
  const patches: Patch[] = []
  let end = 0
  for (const { from, to, expected: quote, replacement } of edits.sort((a, b) => a.from - b.from)) {
    const patch = { from, to, quote, replacement }
    if (
      from < end ||
      !within(from, to, selection) ||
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
