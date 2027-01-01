import { diff } from '@codemirror/merge'
import type { OpenFile, Passage, Thread } from '../../api'
import { noteOfPart, partKey, type SourceRange } from '../../markdown/passages'
import { addPart, joinParts, partLabel, partMentions, renumber } from './parts'

/** What the owner writes in a chat. */
export interface Written {
  text: string
  /** The parts that go along, whether the text has their labels or not. */
  passages?: Passage[]
}

/** The prompt of a page's chat before it is sent. */
export interface PromptDraft extends Written {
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
  /** The note that was open beside the chat when it was sent, unless that is the one of the chat. */
  page?: string
  /** The file that covered the note then. */
  open?: OpenFile
  /** The answer that it follows. Without one, it goes to the end of the chat as it shows. */
  after?: string
  /** It stays until the owner sends it, or something before it: an answer failed or was stopped. */
  held?: boolean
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
  /** From 2 on, a part goes along without a label. Before, one that lost its label was only kept. */
  version?: number
}
export const draftsVersion = 2

/** Leaves out the parts without a label. */
function labeled<T extends PromptDraft>(message: T): T {
  if (!message.passages) return message
  const named = new Set(partMentions(message.text, message.passages).map(({ passage }) => passage))
  return { ...message, passages: named.size ? message.passages.filter((one) => named.has(one)) : undefined }
}

export function readDrafts(stored: StoredDrafts): Drafts {
  const { queue = [], place, inputs, unsaved, comments = unsaved ? [unsaved] : [], version = 1 } = stored
  const { selection, ...prompt } = stored.prompt
  if (selection) {
    const { passage, passages } = addPart(selection)
    prompt.text = partLabel(passage) + ' ' + prompt.text
    prompt.passages = passages
  }
  const read = version < draftsVersion ? labeled : <T>(message: T) => message
  return { prompt: read(prompt), queue: queue.map(read), place, inputs, comments }
}

const joinText = (stored = '', written = '') => [stored, written].filter(Boolean).join('\n')

/** Puts what was written behind what was there before. */
export function joinPrompts(stored: PromptDraft, written: PromptDraft): PromptDraft {
  const { text, passages } = renumber(written, stored.passages)
  return {
    ...stored,
    ...written,
    text: joinText(stored.text, text),
    passages: joinParts(stored.passages, passages),
  }
}

/** Makes one message of two that wait. The model is the one chosen last. */
export function joinWaiting(first: Waiting, second: Waiting): Waiting {
  const { text, passages, model, reasoningEffort, open = first.open } = renumber(second, first.passages)
  return {
    ...first,
    text: `${first.text.trimEnd()}\n\n${text}`,
    passages: joinParts(first.passages, passages),
    model,
    reasoningEffort,
    open,
  }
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
 * Moves unsent comments and the parts of messages along with their text when a note
 * changes. An edit inside one leaves it where it is, so that undoing the
 * edit brings it back. It never moves to another copy of the same words. `chat` is where
 * the drafts belong: to this note, to another one or to a chat without a note.
 */
export function followText(drafts: Drafts, before: string, after: string, note = '', chat = note): Drafts {
  const { prompt, queue } = drafts
  const comments = chat === note ? drafts.comments : []
  const isHere = (part: Passage) => noteOfPart(part, chat) === note
  if (!comments.length && ![prompt, ...queue].some(({ passages }) => passages?.some(isHere))) return drafts
  const changes = diff(before, after, { scanLimit: 500, timeout: 35 })
  let moved = false
  const follow = <T extends SourceRange>(range: T): T => {
    const last = changes.findLast((change) => change.toA <= range.from)
    if (!last || last.toA === last.toB) return range
    moved = true
    const offset = last.toB - last.toA
    return { ...range, from: range.from + offset, to: range.to + offset }
  }
  const pointing = <T extends PromptDraft>(message: T): T =>
    message.passages
      ? { ...message, passages: message.passages.map((one) => (isHere(one) ? follow(one) : one)) }
      : message
  const next = {
    ...drafts,
    comments: chat === note ? comments.map(follow) : drafts.comments,
    prompt: pointing(prompt),
    queue: queue.map(pointing),
  }
  return moved ? next : drafts
}

/** Whether a message says something else than another one, or points at something else. */
export function isChanged(a: Written, b: Written) {
  const keys = ({ passages = [] }: Written) => passages.map(partKey).join()
  return a.text.trim() !== b.text.trim() || keys(a) !== keys(b)
}

/** Whether nothing is written, and no part is chosen. */
export const isBlank = ({ text, passages }: Written) => !text.trim() && !passages?.length
