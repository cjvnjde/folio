import type {
  Activity,
  AnswerActivity,
  AnswerEdits,
  ChatMessage,
  Conversation,
  Passage,
  RunInfo,
} from '../../api'
import type { Drafts, PromptDraft, Written } from '../message/drafts'
import type { AskedPermission } from '../answer/Permission'
import type { AskedOwner } from '../answer/Question'
import type { ChatEnd } from './versions'

/** A message on its way: a comment that is being saved, or a run of the assistant. */
export interface Pending {
  user: ChatMessage
  controller: AbortController
  /** Set for a comment. */
  threadId?: string
  /** Set for a message in a chat, which is not always the open one. */
  conversationId?: string
  /** Whether the assistant answers it. */
  ai: boolean
  /** The messages that waited and that it is made of, itself first. */
  joined?: string[]
  /** The note that it is about, unless that is the one of the chat. */
  page?: string
  /** The ID of the file that covered the note when it was sent. */
  open?: string
  /** The server has it, so that others can wait for it there. */
  started?: boolean
  /** The answer so far. */
  stream?: string
  progress?: string
  /** What the assistant did so far. */
  activity?: Activity[]
  /** The answer that the message follows, or nothing for the first message of a chat. */
  after?: string
  /** What the assistant waits for: whether it may call an MCP server, or what it wants to know. */
  question?: AskedPermission | AskedOwner
}

/** What a summary of a chat is for: to take the place of its older messages, or to start a new chat. */
export type Summary = 'compact' | 'handoff'

/** The ID that the answer to a message gets, here and on the server. */
export const answerId = ({ user }: Pending) => user.id.replace(/user$/, 'ai')

/** A sent message that is being changed, with what it says by now. */
export interface Editing extends Written {
  id: string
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
  /** The question that is being changed. */
  editing?: Editing
  /** The answers whose list of what the assistant did is open. */
  unfolded: Record<string, boolean>
  loading?: boolean
  /** Whether the server is asked for the first time which chats there are. Not set if it never was. */
  asking?: boolean
  historyLoaded?: boolean
  historyError?: string
  /** One at a time on each note. */
  pending?: Pending
  /** Messages that wait stay where they are: one before them failed or was stopped. */
  paused?: boolean
  /** The chats that got an answer, or failed to, while they were closed. */
  unread: string[]
  /** Runs that can go on after an error. */
  failed: RunInfo[]
  /** By chat, the summary that is being written of it. */
  summarizing: Record<string, Summary | undefined>
  /** By thread or conversation. */
  errors: Record<string, string>
  /** What answers to comments changed in the note. In a chat, that is in the activity. */
  edits: AnswerEdits
  /** What the assistant did for its answers to comments. In a chat, the answer has it. */
  did: AnswerActivity
  /** By thread or conversation, the last request if the note had changed too much for its edits. */
  missed: Record<string, PromptDraft | undefined>
}

/** Why the assistant can't start with something else on a note. Empty when it can. */
export const occupied = ({ pending }: PageState) => {
  if (!pending) return ''
  // It can wait for the owner for days.
  return pending.question
    ? `Answer the assistant in ${pending.threadId ? 'a comment' : 'the chat'} first`
    : 'The assistant still works on this note'
}

/** Whether it can still turn out that there is a chat. */
export const isUnknown = (page: PageState) => page === emptyPage || !!(page.loading || page.asking)

export const emptyPage: PageState = {
  drafts: { prompt: { text: '' }, queue: [], inputs: {}, comments: [] },
  conversations: [],
  ends: {},
  unfolded: {},
  unread: [],
  failed: [],
  summarizing: {},
  errors: {},
  edits: {},
  did: {},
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

/** The messages that wait in a chat, or else in the open one. */
export function waiting({ drafts, conversationId, pending }: PageState, chat = conversationId) {
  return drafts.queue.filter(
    (message) => message.conversationId === chat && !pending?.joined?.includes(message.id),
  )
}

/**
 * The messages that go out next: those that follow in the same chat, then those of the open
 * one, then those of a chat that the owner has left. Where a message came back without an
 * answer, the others wait until the owner sends something there.
 */
export function following(page: PageState, chat = page.pending?.conversationId) {
  const { queue } = page.drafts
  const back = new Set(queue.filter(({ failed }) => failed).map((message) => message.conversationId))
  const others = queue.map((message) => message.conversationId).filter((id) => !back.has(id))
  for (const id of [chat, page.conversationId, ...others]) {
    const list = id ? waiting(page, id) : []
    if (list.length) return list
  }
  return []
}

/** Which version of a chat shows. While a message is on its way there, that ends before it. */
export function chatEnd(page: PageState, chat = page.conversationId): ChatEnd {
  return { after: chatPending(page, chat)?.after, question: page.ends[chat ?? ''] }
}

/** The message on its way in a chat, or else in the open one. */
export function chatPending({ pending, conversationId }: PageState, chat = conversationId) {
  return pending?.conversationId && pending.conversationId === chat ? pending : undefined
}

/** What the messages of the open chat point at, in their order, also those that wait. */
export function chatParts(page: PageState): Passage[] {
  const pending = chatPending(page)
  const messages = [
    ...(conversation(page)?.messages ?? []),
    ...(pending ? [pending.user] : []),
    ...waiting(page),
  ]
  return messages.flatMap(({ passages = [] }) => passages)
}

/** What the assistant wants to know in the open chat. What the owner writes there is the answer. */
export function asked(page: PageState) {
  const question = chatPending(page)?.question
  return question && !('server' in question) ? question : undefined
}

/** All chats, also those whose first message waits, is on its way or got no answer. */
export function allChats({ conversations, pending, failed, drafts }: PageState): Conversation[] {
  const begun = new Map<string, Conversation>()
  const begin = (id: string | undefined, message: ChatMessage) => {
    if (id && !begun.has(id) && !conversations.some((chat) => chat.id === id))
      begun.set(id, { id, messages: [message] })
  }
  if (pending) begin(pending.conversationId, pending.user)
  for (const { id, conversationId, prompt, at } of failed)
    begin(conversationId, { id, author: 'user', text: prompt, at })
  for (const { id, conversationId, text } of drafts.queue)
    begin(conversationId, { id, author: 'user', text, at: '' })
  return [...begun.values(), ...conversations]
}

/** Whether the open chat has something new to read. */
export const isUnread = ({ unread, conversationId = '' }: PageState) => unread.includes(conversationId)
