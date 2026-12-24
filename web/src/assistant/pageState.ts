import type { AnswerEdits, ChatMessage, Conversation } from '../api'
import type { Drafts, PromptDraft } from './drafts'
import type { Question } from './Permission'

/** A message on its way: a comment that is being saved, or a run of the assistant. */
export interface Pending {
  user: ChatMessage
  controller: AbortController
  /** Set for a comment. The page's chat has none. */
  threadId?: string
  /** Whether the assistant answers it. */
  ai: boolean
  /** The answer so far. */
  stream?: string
  progress?: string
  /** A call to an MCP server that waits for the owner. */
  question?: Question
  /** The answer changes a picture. */
  image?: boolean
}

/** What the assistant knows about one note. */
export interface PageState {
  drafts: Drafts
  draftsLoaded?: boolean
  conversations: Conversation[]
  /** The open chat. It has no conversation yet before the first answer. */
  conversationId?: string
  icons: Record<string, string | File>
  loading?: boolean
  historyLoaded?: boolean
  historyError?: string
  /** One at a time on each note. */
  pending?: Pending
  /** The chat got an answer, or failed to, while its conversation was closed. */
  unread?: boolean
  /** By thread, or "page" for the chat. */
  errors: Record<string, string>
  /** What answers changed in the note, in chats and comments. */
  edits: AnswerEdits
  /** By thread or conversation, the last request if the note had changed too much for its edits. */
  missed: Record<string, PromptDraft | undefined>
}

export const emptyPage: PageState = {
  drafts: { prompt: { text: '' }, inputs: {}, comments: [] },
  conversations: [],
  icons: {},
  errors: {},
  edits: {},
  missed: {},
}

/** The open chat, once it has messages. */
export function conversation(page: PageState) {
  return page.conversations.find((c) => c.id === page.conversationId)
}

/** The message on its way in the page's chat, not one of a comment. */
export function chatPending({ pending }: PageState) {
  return pending?.threadId ? undefined : pending
}
