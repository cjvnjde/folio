import type { BlockLayout, AssistantProps, Document, Passage, Patch, Range, Thread } from '../types'

export interface Edit {
  layout?: BlockLayout
  from: number
  to: number
  expected: string
  replacement: string
}
export interface Change {
  applied: boolean
  edits?: Pick<Patch, 'quote' | 'replacement'>[]
  prompt: string
  passages?: Passage[]
}

// Offsets refer to exact UTF-16 source, not rendered text or CodeMirror's LF view.
function boundary(text: string, at: number) {
  return (
    Number.isInteger(at) &&
    at >= 0 &&
    at <= text.length &&
    !(text[at - 1] === '\r' && text[at] === '\n') &&
    !(text.charCodeAt(at) >= 0xdc00 && text.charCodeAt(at) <= 0xdfff)
  )
}

export function matches(text: string, range: Range) {
  return (
    boundary(text, range.from) &&
    boundary(text, range.to) &&
    range.from <= range.to &&
    text.slice(range.from, range.to) === range.quote
  )
}

export function scope({ from, to, quote }: Range): Range {
  return { from, to, quote }
}

export function anchor(doc: Document, range: Range) {
  const { text } = doc
  const start = Math.max(0, range.from - 64)
  const end = Math.min(text.length, range.to + 64)
  return {
    ...scope(range),
    documentId: doc.id,
    baseRevision: doc.revision,
    prefix: text.slice(boundary(text, start) ? start : start + 1, range.from),
    suffix: text.slice(range.to, boundary(text, end) ? end : end - 1),
    visible:
      range.quote
        .replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/(\*\*|__|~~|`+)(.+?)\1/g, '$2')
        .replace(/\s+/g, ' ')
        .trim() || range.quote,
  }
}

export function within(from: number, to: number, selection?: Range | Range[]) {
  if (!selection) return true
  const ranges = Array.isArray(selection) ? selection : [selection]
  return ranges.some((r) => r.from <= from && r.to >= to)
}

export function validate(base: string, edits: Edit[], selection?: Range | Range[]): Patch[] {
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

function retarget(thread: Thread, before: string, after: string, mapped: Patch[]): Range | undefined {
  if (mapped.some((p) => p.from < thread.from || p.to > thread.to)) return
  const from = thread.from
  const to = thread.to + after.length - before.length
  if (to > from) return { from, to, quote: after.slice(from, to) }
}
