import type { ChatMessage, Conversation } from '../api'
import type { Change } from './changes'
import type { Drafts } from './drafts'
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
  /** What the last answer changed, by thread or conversation. */
  changes: Record<string, Change>
}

export const emptyPage: PageState = {
  drafts: { prompt: { text: '' }, inputs: {}, comments: [] },
  conversations: [],
  icons: {},
  errors: {},
  changes: {},
}

/** The open chat, once it has messages. */
export function conversation(page: PageState) {
  return page.conversations.find((c) => c.id === page.conversationId)
}

/** The message on its way in the page's chat, not one of a comment. */
export function chatPending({ pending }: PageState) {
  return pending?.threadId ? undefined : pending
}
