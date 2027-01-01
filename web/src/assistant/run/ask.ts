import type { Document, Entry, OpenFile, Passage, RunEvent, Thread } from '../../api'
import { findParts, isThere, noteOfPart, scope } from '../../markdown/passages'
import type { PromptDraft } from '../message/drafts'
import { modelSettings } from '../state/models'
import { chatOf } from '../state/ownChat'
import type { AssistantProps } from '../state/types'
import { abortable } from './abortable'
import type { Book } from './book'
import { lookAtCanvas } from './canvas'
import { savedMarks } from './images'
import type { Progress } from './pending'
import { run } from './run'

/** A message with its note as that was when it was sent. What the answer does is checked against that. */
export interface Request {
  /** Names the run and, as on the server, the two messages of the turn. */
  id: string
  /** Where the message belongs: the note of the chat or the comment, or the key of the chat. */
  key: string
  /** The note that it is about, which can be another one that is open beside the chat. */
  doc: Document
  /** The ID of that. Not set if the message is about no note. */
  about?: string
  text: string
  /** The model for it, and how long it thinks. Comments have the workspace's defaults. */
  model?: PromptDraft
  question: string
  passages?: Passage[]
  /** The file that covers the note. */
  open?: OpenFile
  image?: Entry
  /** Files that the assistant may read. */
  autoIds?: string[]
  /** Files that it only gets to know the names of. */
  linkIds?: string[]
  /** MCP servers that the message mentions. Only this message can use them. */
  servers?: string[]
  /** Skills explicitly invoked with "/" in this message. */
  skills?: string[]
  /** A comment belongs to a thread, a prompt to a conversation. */
  thread?: Thread
  conversationId?: string
  /** The ID of that thread or conversation. What goes wrong shows there. */
  discussion: string
  /** The messages that waited and that it is made of, itself first. */
  joined?: string[]
  /** The answer that a prompt follows. */
  after?: string
  signal: AbortSignal
  /** The workspace, for as long as this page should make the changes: see `visiting` of the book. */
  current: () => AssistantProps | undefined
}

/** A message whose note has not been read yet. */
export type Unread = Omit<Request, 'doc' | 'text'>

/** Puts a message together with its note. Fails when words that it quotes are no longer there. */
export function prepare(message: Unread, doc: Document, text = doc.text): Request {
  const { key, thread } = message
  // The drafts follow the open note, but not a message that was on its way, or is sent again,
  // or whose note is closed.
  const passages = message.passages && findParts(message.passages, key, { id: doc.id, text })
  // The words of another note are read wherever they are by now.
  const quoted = thread ? [thread] : (passages ?? []).filter((part) => noteOfPart(part, key) === doc.id)
  if (!quoted.every((range) => isThere(text, range)) || (thread && thread.status !== 'open'))
    throw new Error('A quote from the note has changed. Select it again before sending.')
  return { ...message, doc, text, passages }
}

/**
 * Asks the assistant and follows its answer. Gives nothing when that came while this page was cut
 * off. What the assistant reads has to be on the server first.
 */
export async function ask(
  book: Book,
  request: Request,
  progress: (update: Progress) => void,
): Promise<RunEvent | undefined> {
  const { key, doc, about, thread, question, open, image, signal } = request
  const { autoIds = [], linkIds = [], servers, skills } = request
  const { vault } = book.props
  signal.throwIfAborted()
  if (thread || open || autoIds.length || linkIds.length || skills?.length || !doc.revision) {
    await abortable(vault.flush(), signal)
    await abortable(vault.sync(), signal)
  }
  const baseRevision = about
    ? doc.revision || (await abortable(vault.read(about), signal)).revision
    : undefined
  if (about && !baseRevision) throw new Error('Sync this note before sending to AI.')
  return run(
    {
      requestId: request.id,
      documentId: chatOf(key) ? undefined : key,
      pageId: about === key ? undefined : about,
      baseRevision,
      text: request.text,
      ...modelSettings(book.props, request.model ?? { text: '' }),
      prompt: question,
      theme: book.props.dark ? 'dark' : 'light',
      passages: request.passages,
      open,
      selection: thread && scope(thread),
      autoIds,
      linkIds,
      servers: servers?.length ? servers : undefined,
      skills: skills?.length ? skills : undefined,
      conversationId: request.conversationId,
      joined: request.joined,
      threadId: thread?.id,
      picture: image && { id: image.id, hash: image.hash, marks: await savedMarks(vault, image, signal) },
      after: request.after?.replace(/-ai$/, ''),
    },
    signal,
    {
      started(sent = request.joined) {
        progress({ started: true, joined: sent })
        book.unqueue(key, ...(sent ?? []))
      },
      update: progress,
      look: (call) => lookAtCanvas(() => book.props.vault, book.props.dark, call),
      compacted: (value) => book.compacted(key, request.conversationId, value),
      unmade: (reason) => book.setError(key, request.conversationId!, reason, `${request.id}-ai`),
    },
  )
}
