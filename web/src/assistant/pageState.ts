import type { Activity, AnswerEdits, ChatMessage, Conversation, RunInfo } from '../api'
import type { Drafts, PromptDraft } from './drafts'
import type { Question } from './Permission'
import type { ChatEnd } from './versions'

/** A message on its way: a comment that is being saved, or a run of the assistant. */
export interface Pending {
  user: ChatMessage
  controller: AbortController
  /** Set for a comment. The page's chat has none. */
  threadId?: string
  /** Whether the assistant answers it. */
  ai: boolean
  /** The messages that waited and that it is made of, itself first. */
  joined?: string[]
  /** The server has it, so that others can wait for it there. */
  started?: boolean
  /** The answer so far. */
  stream?: string
  progress?: string
  /** What the assistant did so far. */
  activity?: Activity[]
  /** The answer that the message follows, or nothing for the first message of a chat. */
  after?: string
  /** A call to an MCP server that waits for the owner. */
  question?: Question
}

/** What the assistant knows about one note. */
export interface PageState {
  drafts: Drafts
  draftsLoaded?: boolean
  conversations: Conversation[]
  /** The open chat. It has no conversation yet before the first answer. */
  conversationId?: string
  /** By chat, the question that ends the version of it that shows. Without one, it is the newest. */
  ends: Record<string, string | undefined>
  /** The question that is being changed, with its new text. */
  editing?: { id: string; text: string }
  /** The answers whose list of what the assistant did is open. */
  unfolded: Record<string, boolean>
  icons: Record<string, string | File>
  loading?: boolean
  historyLoaded?: boolean
  historyError?: string
  /** One at a time on each note. */
  pending?: Pending
  /** Messages that wait stay where they are: one before them failed or was stopped. */
  paused?: boolean
  /** The chat got an answer, or failed to, while its conversation was closed. */
  unread?: boolean
  /** Runs that can go on after an error. */
  failed: RunInfo[]
  /** By thread, or "page" for the chat. */
  errors: Record<string, string>
  /** What answers changed in the note, in chats and comments. */
  edits: AnswerEdits
  /** By thread or conversation, the last request if the note had changed too much for its edits. */
  missed: Record<string, PromptDraft | undefined>
}

export const emptyPage: PageState = {
  drafts: { prompt: { text: '' }, queue: [], inputs: {}, comments: [] },
  conversations: [],
  ends: {},
  unfolded: {},
  icons: {},
  failed: [],
  errors: {},
  edits: {},
  missed: {},
}

/** The open chat, once it has messages. */
export function conversation(page: PageState) {
  return page.conversations.find((c) => c.id === page.conversationId)
}

/** What failed in a thread, or without one in the open chat, and can go on. */
export function failure({ failed, conversationId }: PageState, threadId?: string) {
  return failed.find((run) => (threadId ? run.threadId === threadId : talk(run) === conversationId))
}

/** The chat or the thread that a run belongs to. */
export const talk = (run: RunInfo) => run.threadId ?? run.conversationId

/** The messages that wait in the open chat. */
export function waiting({ drafts, conversationId, pending }: PageState) {
  return drafts.queue.filter(
    (message) => message.conversationId === conversationId && !pending?.joined?.includes(message.id),
  )
}

/** Which version of the open chat shows. While a message is on its way, that ends before it. */
export function chatEnd(page: PageState): ChatEnd {
  return { after: chatPending(page)?.after, question: page.ends[page.conversationId ?? ''] }
}

/** The message on its way in the page's chat, not one of a comment. */
export function chatPending({ pending }: PageState) {
  return pending?.threadId ? undefined : pending
}
