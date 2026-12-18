import { diffChars } from 'diff'
import type { AssistantProps, Document, Patch, Range, Thread } from '../types'

export interface Edit {
  from: number
  to: number
  expected: string
  replacement: string
}
export interface Change {
  base: string
  patches: Patch[]
  selection?: Range
  threadId?: string
  prompt: string
  contextIds: string[]
  state: 'proposed' | 'applied' | 'undone' | 'stale' | 'restoration'
  inverse?: Patch[]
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

export function validate(base: string, edits: Edit[], selection?: Range): Patch[] {
  const patches: Patch[] = []
  let end = selection?.from ?? 0
  for (const { from, to, expected: quote, replacement } of edits.sort((a, b) => a.from - b.from)) {
    const patch = { from, to, quote, replacement }
    if (
      from < end ||
      to > (selection?.to ?? base.length) ||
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

// Providers can replace an entire section to change one word. Keep unchanged
// spans outside the undo transaction so later typing in them survives.
function changedSpans(patch: Patch): Patch[] {
  const { quote, replacement } = patch
  if (!quote || !replacement) return [patch]
  const parts = diffChars(quote, replacement, { maxEditLength: 512 })
  if (!parts) return [patch]
  const result: Patch[] = []
  let from = 0,
    to = 0,
    insert = ''
  function emit() {
    if (to !== from || insert)
      result.push({
        from: patch.from + from,
        to: patch.from + to,
        quote: quote.slice(from, to),
        replacement: insert,
      })
    insert = ''
  }
  for (const part of parts) {
    if (part.added) insert += part.value
    else if (part.removed) to += part.value.length
    else {
      emit()
      from = to += part.value.length
    }
  }
  emit()
  if (result.some((p) => !boundary(quote, p.from - patch.from) || !boundary(quote, p.to - patch.from)))
    return [patch]
  return result
}

function inverse(mapped: Patch[]) {
  let offset = 0
  const result: Patch[] = []
  for (const { from, quote, replacement } of mapped) {
    const at = from + offset
    offset += replacement.length - quote.length
    const patches = changedSpans({
      from: at,
      to: at + replacement.length,
      quote: replacement,
      replacement: quote,
    })
    for (const patch of patches) {
      const prior = result.at(-1)
      // Two adjacent deletions become insertions at the same offset.
      if (prior && prior.from === patch.from) {
        prior.to = patch.to
        prior.quote += patch.quote
        prior.replacement += patch.replacement
      } else result.push(patch)
    }
  }
  return result
}

export function applyChange(props: AssistantProps, id: string, change: Change): Change {
  const editor = props.editor.current
  const doc = props.vault.doc
  const undo = change.state === 'applied' || change.state === 'restoration'
  const conflict: Change = { ...change, state: undo ? 'restoration' : 'stale' }
  if (!editor || !doc || doc.id !== id) return undo ? conflict : change
  const thread = change.threadId && doc.threads?.find((t) => t.id === change.threadId)
  const before = editor.getText()
  if (
    !undo &&
    change.threadId &&
    (!thread ||
      thread.status !== 'open' ||
      thread.quote !== change.selection?.quote ||
      !matches(before, thread))
  )
    return conflict

  let base = change.base
  let patches = change.inverse ?? change.patches
  if (!undo && thread && change.selection) {
    // The thread has a verified live anchor. Do not let a duplicate quote
    // elsewhere in the document become a new target after a reattachment.
    const offset = thread.from - change.selection.from
    patches = patches.map((p) => ({ ...p, from: p.from + offset, to: p.to + offset }))
    base = before
  }
  let result = conflict
  const applied = editor.apply(base, patches, (mapped) => {
    const after = editor.getText()
    result = undo
      ? { ...change, state: 'undone' }
      : { ...change, state: 'applied', base: after, inverse: inverse(mapped) }
    if (!thread) return
    const updated = retarget(thread, before, after, mapped, undo)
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
  return applied ? result : conflict
}

function retarget(
  thread: Thread,
  before: string,
  after: string,
  mapped: Patch[],
  undo: boolean,
): Range | undefined {
  if (
    thread.status === 'detached' &&
    undo &&
    mapped.length === 1 &&
    mapped[0].replacement === thread.quote
  ) {
    const { from } = mapped[0]
    return { from, to: from + thread.quote.length, quote: thread.quote }
  }
  if (
    thread.status !== 'open' ||
    !matches(before, thread) ||
    mapped.some((p) => p.from < thread.from || p.to > thread.to)
  )
    return
  const from = thread.from
  const to = thread.to + after.length - before.length
  if (to > from) return { from, to, quote: after.slice(from, to) }
}
