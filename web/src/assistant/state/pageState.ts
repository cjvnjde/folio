import type {
  Activity,
  AnswerActivity,
  AnswerEdits,
  ChatMessage,
  Conversation,
  Passage,
  RunInfo,
} from '../../api'
import type { Drafts, PromptDraft, Waiting, Written } from '../message/drafts'
import type { AskedPermission } from '../answer/Permission'
import type { AskedOwner } from '../answer/Question'
import { answerTo, ChatTree, type OpenTurn, type ShownChat } from './versions'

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
  /** The question that it is another version of. */
  was?: string
  /** What the assistant waits for: whether it may call an MCP server, or what it wants to know. */
  question?: AskedPermission | AskedOwner
}

/** What a summary of a chat is for: to take the place of its older messages, or to start a new chat. */
export type Summary = 'compact' | 'handoff'

/** The ID that the answer to a message gets, here and on the server. */
export const answerId = ({ user }: Pending) => answerTo(user.id)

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
  /**
   * By chat, a question in the version of it that shows. What came after that question since shows
   * as well. Without one, it is the version with the newest message.
   */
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
  /** What is on its way: one at the end of each version of a chat, and one in each comment. */
  running: Pending[]
  /** The questions that got an answer, or failed to, while they did not show. */
  unread: Unread[]
  /** Runs that can go on after an error. */
  failed: RunInfo[]
  /** By chat, the summary that is being written of it. */
  summarizing: Record<string, Summary | undefined>
  /** By thread or conversation. */
  errors: Record<string, string>
  /** By conversation, the message that its error or its missed request is about. */
  about: Record<string, string | undefined>
  /** What answers to comments changed in the note. In a chat, that is in the activity. */
  edits: AnswerEdits
  /** What the assistant did for its answers to comments. In a chat, the answer has it. */
  did: AnswerActivity
  /** By thread or conversation, the last request if the note had changed too much for its edits. */
  missed: Record<string, PromptDraft | undefined>
}

/** A question whose answer the owner has not seen yet. */
export interface Unread {
  chat: string
  question: string
}

/** Whether it can still turn out that there is a chat. */
export const isUnknown = (page: PageState) => page === emptyPage || !!(page.loading || page.asking)

export const emptyPage: PageState = {
  drafts: { prompt: { text: '' }, queue: [], inputs: {}, comments: [] },
  conversations: [],
  ends: {},
  unfolded: {},
  running: [],
  unread: [],
  failed: [],
  summarizing: {},
  errors: {},
  about: {},
  edits: {},
  did: {},
  missed: {},
}

/** The open chat, once it has messages. */
export function conversation(page: PageState) {
  return page.conversations.find((c) => c.id === page.conversationId)
}

/** The chat or the thread that a run belongs to. */
export const talk = (run: RunInfo) => run.threadId ?? run.conversationId

/** The answer that a run follows. */
export const parentOf = ({ after }: RunInfo) => after && `${after}-ai`

// The same message each time, so that what shows it doesn't change.
const questions = new WeakMap<RunInfo, ChatMessage>()
export function questionOf(run: RunInfo) {
  const { id, prompt: text, passages, pageId, at } = run
  const question = questions.get(run) ?? { id: `${id}-user`, author: 'user', text, passages, pageId, at }
  questions.set(run, question)
  return question
}

function openTurns({ running, failed }: PageState, chat?: string, last = ''): OpenTurn[] {
  const there = running.filter(({ conversationId }) => chat && conversationId === chat)
  const ids = new Set(there.map(({ user }) => user.id))
  return [
    ...there.map(({ user, after = '' }) => ({ question: user, after })),
    ...failed
      .filter((run) => chat && !run.threadId && run.conversationId === chat)
      .map((run) => ({ question: questionOf(run), after: parentOf(run) ?? last, failed: true }))
      .filter(({ question }) => !ids.has(question.id)),
  ]
}

interface Known {
  open: OpenTurn[]
  tree: ChatTree
  shown: Map<string | undefined, ShownChat>
}

// An answer that grows changes the page many times a second, but not what its chats are made of.
const trees = new WeakMap<object, Known>()

const same = (a: OpenTurn[], b: OpenTurn[]) =>
  a.length === b.length &&
  a.every((turn, at) => turn.question === b[at].question && turn.after === b[at].after)

function known(page: PageState, id = page.conversationId): Known {
  const chat = page.conversations.find((chat) => chat.id === id)
  const open = openTurns(page, id, chat?.messages.at(-1)?.id)
  const key = chat ?? open[0]?.question
  const before = key && trees.get(key)
  if (before && same(before.open, open)) return before
  const now = { open, tree: new ChatTree(chat, open), shown: new Map() }
  if (key) trees.set(key, now)
  return now
}

/** All versions of a chat, or else of the open one. */
export const treeOf = (page: PageState, chat?: string) => known(page, chat).tree

/** The version of a chat that shows, or would if it was open. */
export function shownChat(page: PageState, chat = page.conversationId): ShownChat {
  const { tree, shown } = known(page, chat)
  const end = page.ends[chat ?? '']
  const version = shown.get(end) ?? tree.show(end)
  shown.set(end, version)
  return version
}

/** Whether a message is in a version of its chat that doesn't show. */
export const isHidden = (page: PageState, message: string, chat?: string) =>
  treeOf(page, chat).has(message) &&
  !shownChat(page, chat).messages.some(({ id }) => id === message || answerTo(id) === message)

/** What failed in a thread, or without one at the end of the open chat, and can go on. */
export function failure(page: PageState, threadId?: string) {
  const { failed, conversationId } = page
  if (threadId) return failed.find((run) => run.threadId === threadId)
  const { last = '' } = shownChat(page)
  const here = failed.filter(
    (run) => conversationId && !run.threadId && run.conversationId === conversationId,
  )
  // One without other versions went back into the field, and the chat ends before it.
  return (
    here.find((run) => answerTo(questionOf(run).id) === last) ??
    here.find((run) => !treeOf(page).has(questionOf(run).id) && (parentOf(run) ?? last) === last)
  )
}

/** What went wrong in the open chat, unless that was in another version of it. */
export function problem(page: PageState) {
  const { conversationId: chat = '', errors, missed, about } = page
  const message = about[chat]
  return message && isHidden(page, message) ? {} : { error: errors[chat], missed: missed[chat] }
}

/** What is on its way at the end of a version of a chat: as the answer with this ID. */
const runningAs = ({ running }: PageState, chat: string, answer?: string) =>
  running.find((pending) => pending.conversationId === chat && answerId(pending) === answer)

/**
 * The answer that a message which waits goes after: the one at the end of its version of the chat,
 * also if that went on since.
 */
export function placeOf(page: PageState, { conversationId, after }: Waiting) {
  const end = after === undefined ? undefined : treeOf(page, conversationId).endAfter(after)
  return end ?? shownChat(page, conversationId).last
}

/** What a message waits for. */
export const waitsFor = (page: PageState, message: Waiting) =>
  runningAs(page, message.conversationId, placeOf(page, message))

// Without those that are on their way already.
function queued({ drafts, running }: PageState, chat?: string) {
  const sent = new Set(running.flatMap(({ joined = [] }) => joined))
  return drafts.queue.filter(({ id, conversationId }) => conversationId === chat && !sent.has(id))
}

/** The messages that wait after this answer, or else in the version of the chat that shows. */
export function waiting(
  page: PageState,
  chat = page.conversationId,
  place = shownChat(page, chat).last,
): Waiting[] {
  return queued(page, chat).filter((message) => placeOf(page, message) === place)
}

/** The messages of a chat that can go out now, all in the same version of it. */
export function ready(page: PageState, chat: string) {
  const free = queued(page, chat).filter((message) => !message.held && !waitsFor(page, message))
  const place = free[0] && placeOf(page, free[0])
  return free.filter((message) => placeOf(page, message) === place)
}

/** The message on its way at the end of a chat as it shows, or else of the open one. */
export const chatPending = (page: PageState, chat = page.conversationId) =>
  chat ? runningAs(page, chat, shownChat(page, chat).last) : undefined

/** What the messages of the open chat point at, in their order, also those that wait. */
export function chatParts(page: PageState): Passage[] {
  const { conversationId } = page
  const messages = [
    ...(conversation(page)?.messages ?? []),
    ...page.running
      .filter((pending) => conversationId && pending.conversationId === conversationId)
      .map(({ user }) => user),
    ...queued(page, conversationId),
  ]
  return messages.flatMap(({ passages = [] }) => passages)
}

/** What the assistant wants to know in the open chat. What the owner writes there is the answer. */
export function asked(page: PageState) {
  const question = chatPending(page)?.question
  return question && !('server' in question) ? question : undefined
}

/** All chats, also those whose first message waits, is on its way or got no answer. */
export function allChats({ conversations, running, failed, drafts }: PageState): Conversation[] {
  const begun = new Map<string, Conversation>()
  const begin = (id: string | undefined, message: ChatMessage) => {
    if (id && !begun.has(id) && !conversations.some((chat) => chat.id === id))
      begun.set(id, { id, messages: [message] })
  }
  for (const { conversationId, user } of running) begin(conversationId, user)
  for (const run of failed) begin(run.conversationId, questionOf(run))
  for (const { id, conversationId, text } of drafts.queue)
    begin(conversationId, { id, author: 'user', text, at: '' })
  return [...begun.values(), ...conversations]
}

/** Whether the open chat has something new to read, as it shows. */
export const isUnread = (page: PageState) =>
  page.unread.some(({ chat, question }) => chat === page.conversationId && !isHidden(page, question))
