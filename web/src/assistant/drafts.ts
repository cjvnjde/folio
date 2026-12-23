import { diff } from '@codemirror/merge'
import type { Passage, Thread } from '../api'
import type { SourceRange } from '../markdown/passages'
import { addPassage, passageLabel } from './context'

/** The prompt of a page's chat before it is sent. */
export interface PromptDraft {
  text: string
  passages?: Passage[]
  // Only choices that differ from the workspace's defaults.
  model?: string
  reasoningEffort?: string
}

/** Everything written on a page that nobody has received yet. */
export interface Drafts {
  prompt: PromptDraft
  // Unsent comments and replies by thread.
  inputs: Record<string, { text: string }>
  // Threads that have no message yet.
  comments: Thread[]
}

/** Drafts as this or an older version of Folio stored them. */
export interface StoredDrafts extends Omit<Drafts, 'prompt' | 'comments'> {
  // Before a prompt could quote several passages it had one, outside its text.
  prompt: PromptDraft & { selection?: SourceRange | null }
  comments?: Thread[]
  // Before a page could have several unsent comments.
  unsaved?: Thread
}

export function readDrafts({ prompt, inputs, unsaved, comments }: StoredDrafts): Drafts {
  const { selection, ...current } = prompt
  if (selection) {
    const { passage, passages } = addPassage([], selection)
    current.text = passageLabel(passage.id) + ' ' + current.text
    current.passages = passages
  }
  return { prompt: current, inputs, comments: comments ?? (unsaved ? [unsaved] : []) }
}

const joinText = (stored = '', written: string) => [stored, written].filter(Boolean).join('\n')

function joinPrompts(stored: PromptDraft, written: PromptDraft): PromptDraft {
  // The numbers of its passages could already have another meaning in the stored one.
  if (written.passages?.length) return written
  return {
    ...stored,
    ...written,
    text: joinText(stored.text, written.text),
    passages: stored.passages,
  }
}

/** Adds what was written while the stored drafts were loading to those drafts. */
export function joinDrafts(stored: Drafts, written: Drafts): Drafts {
  const inputs = { ...stored.inputs }
  for (const [key, { text }] of Object.entries(written.inputs))
    inputs[key] = { text: joinText(inputs[key]?.text, text) }
  return {
    prompt: joinPrompts(stored.prompt, written.prompt),
    inputs,
    comments: [...stored.comments, ...written.comments],
  }
}

/**
 * Moves unsent comments and quoted passages along with their text when the note
 * changes. An edit inside a passage leaves it where it is, so that undoing the
 * edit brings it back. It never moves to another copy of the same words.
 */
export function followText(drafts: Drafts, before: string, after: string): Drafts {
  const { prompt, comments } = drafts
  if (!comments.length && !prompt.passages?.length) return drafts
  const changes = diff(before, after, { scanLimit: 500, timeout: 35 })
  let moved = false
  const follow = <T extends SourceRange>(range: T): T => {
    const last = changes.findLast((change) => change.toA <= range.from)
    if (!last || last.toA === last.toB) return range
    moved = true
    const offset = last.toB - last.toA
    return { ...range, from: range.from + offset, to: range.to + offset }
  }
  const next = {
    ...drafts,
    comments: comments.map(follow),
    prompt: prompt.passages ? { ...prompt, passages: prompt.passages.map(follow) } : prompt,
  }
  return moved ? next : drafts
}
