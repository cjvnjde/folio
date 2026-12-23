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
