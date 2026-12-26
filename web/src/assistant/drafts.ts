import { diff } from '@codemirror/merge'
import type { OpenFile, Passage, Thread } from '../api'
import type { SourceRange } from '../markdown/passages'
import { addPassage, passageLabel, passageMentions } from './context'

/** The prompt of a page's chat before it is sent. */
export interface PromptDraft {
  text: string
  passages?: Passage[]
  // Only choices that differ from the workspace's defaults.
  model?: string
  reasoningEffort?: string
  /** The run that it comes back from without an answer. That can still go on. */
  failed?: string
}

/** A message that waits for the answer before it. */
export interface Waiting extends PromptDraft {
  /** Names its run, so that the server never answers it twice. */
  id: string
  conversationId: string
  /** The file that covered the note when it was sent. */
  open?: OpenFile
}

/** Everything written on a page that nobody has received yet. */
export interface Drafts {
  prompt: PromptDraft
  // Sent, but not to the server yet. The first one goes first.
  queue: Waiting[]
  // Where the prompt goes among those that wait, when it came from there. Otherwise last.
  place?: number
  // Unsent comments and replies by thread.
  inputs: Record<string, { text: string }>
  // Threads that have no message yet.
  comments: Thread[]
}

/** Drafts as this or an older version of Folio stored them. */
export interface StoredDrafts extends Omit<Drafts, 'prompt' | 'queue' | 'comments'> {
  // Before a prompt could quote several passages it had one, outside its text.
  prompt: PromptDraft & { selection?: SourceRange | null }
  queue?: Waiting[]
  comments?: Thread[]
  // Before a page could have several unsent comments.
  unsaved?: Thread
}

export function readDrafts({ prompt, queue = [], place, inputs, unsaved, comments }: StoredDrafts): Drafts {
  const { selection, ...current } = prompt
  if (selection) {
    const { passage, passages } = addPassage([], selection)
    current.text = passageLabel(passage.id) + ' ' + current.text
    current.passages = passages
  }
  return { prompt: current, queue, place, inputs, comments: comments ?? (unsaved ? [unsaved] : []) }
}

const joinText = (stored = '', written = '') => [stored, written].filter(Boolean).join('\n')

// The passages of two messages in one. Both can have a first one, so those of the second get new numbers.
function joinPassages(first: PromptDraft, second: PromptDraft) {
  let { text } = second
  let { passages } = first
  // From the end, so that the places before stay right.
  for (const mention of passageMentions(text, second.passages).toReversed()) {
    const added = addPassage(passages, mention.passage)
    passages = added.passages
    text = text.slice(0, mention.from) + passageLabel(added.passage.id) + text.slice(mention.to)
  }
  return { text, passages }
}

/** Puts what was written behind what was there before. */
export function joinPrompts(stored: PromptDraft, written: PromptDraft): PromptDraft {
  const { text, passages } = joinPassages(stored, written)
  return { ...stored, ...written, text: joinText(stored.text, text), passages }
}

/** Makes one message of two that wait. The model is the one chosen last. */
export function joinWaiting(first: Waiting, second: Waiting): Waiting {
  const { text, passages } = joinPassages(first, second)
  const { model, reasoningEffort, open = first.open } = second
  return { ...first, text: `${first.text.trimEnd()}\n\n${text}`, passages, model, reasoningEffort, open }
}

/** Adds what was written while the stored drafts were loading to those drafts. */
export function joinDrafts(stored: Drafts, written: Drafts): Drafts {
  const inputs = { ...stored.inputs }
  for (const [key, { text }] of Object.entries(written.inputs))
    inputs[key] = { text: joinText(inputs[key]?.text, text) }
  return {
    prompt: joinPrompts(stored.prompt, written.prompt),
    queue: [...stored.queue, ...written.queue],
    place: stored.place,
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
  const { prompt, queue, comments } = drafts
  if (!comments.length && ![prompt, ...queue].some(({ passages }) => passages?.length)) return drafts
  const changes = diff(before, after, { scanLimit: 500, timeout: 35 })
  let moved = false
  const follow = <T extends SourceRange>(range: T): T => {
    const last = changes.findLast((change) => change.toA <= range.from)
    if (!last || last.toA === last.toB) return range
    moved = true
    const offset = last.toB - last.toA
    return { ...range, from: range.from + offset, to: range.to + offset }
  }
  const quoting = <T extends PromptDraft>(message: T): T =>
    message.passages
      ? { ...message, passages: message.passages.map((one) => (one.file ? one : follow(one))) }
      : message
  const next = {
    ...drafts,
    comments: comments.map(follow),
    prompt: quoting(prompt),
    queue: queue.map(quoting),
  }
  return moved ? next : drafts
}
