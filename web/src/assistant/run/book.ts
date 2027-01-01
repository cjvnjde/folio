import type { EditorState } from '@codemirror/state'
import {
  addToRun,
  continueRun,
  getChat,
  getConversations,
  getCommentActivity,
  getEdits,
  getRuns,
  statusOf,
  stopRun,
  type ChatMessage,
  type Compacted,
  type Conversation,
  type Document,
  type Passage,
  type Activity,
  type ProposedEdit,
  type RunInfo,
  type Thread,
} from '../../api'
import { openFileNow } from '../../editor/parts/fullView'
import { errorMessage } from '../../lib/errors'
import { left } from '../../lib/left'
import { anchor, findParts, partKey, type Quoted, type SourceRange } from '../../markdown/passages'
import { noteRemembered } from '../../memory/lines'
import {
  draftsVersion,
  followText,
  isBlank,
  isChanged,
  joinDrafts,
  joinPrompts,
  joinWaiting,
  readDrafts,
  type Drafts,
  type PromptDraft,
  type Waiting,
  type Written,
} from '../message/drafts'
import { titleOf } from '../../chats/title'
import { Handover, together } from './handover'
import { chatOf, openNote, pageOf } from '../state/ownChat'
import { FRESH_CHAT_DELAY_MS, isFreshChat } from '../state/freshChat'
import {
  answerId,
  asked,
  chatParts,
  chatPending,
  conversation,
  emptyPage,
  failure,
  isHidden,
  isUnread,
  parentOf,
  placeOf,
  questionOf,
  ready,
  shownChat,
  talk,
  treeOf,
  waiting,
  waitsFor,
  type PageState,
  type Pending,
} from '../state/pageState'
import { answerTo } from '../state/versions'
import { addPart, inWords, renumber, retyped, samePart } from '../message/parts'
import type { AskedOwner } from '../answer/Question'
import { readPrivate, writePrivate, type PagePrivates } from '../state/pageStorage'
import { waits } from '../state/steps'
import { abortable } from './abortable'
import { adopt } from './adopt'
import { Debts } from './debts'
import { pendingRun } from './pending'
import { submit, type Comment, type Prompt } from './submit'
import { dropPrivate, notePrivates, type NotePrivate } from '../../sync/storage'
import { Dictation } from '../../voice/dictation'
import { spaced } from '../../voice/placing'
import type { AssistantProps } from '../state/types'

/** A question in a chat, or in a version of it, that the owner doesn't see: what became of it. */
export interface ChatElsewhere {
  /** The page of the chat. */
  key: string
  chat: string
  question: string
  is: 'news' | 'asks' | 'works'
}

// Whether the same messages are on their way, however far they are.
const sameRuns = (a: Pending[], b: Pending[]) =>
  a === b ||
  (a.length === b.length &&
    a.every(({ controller, started }, at) => controller === b[at].controller && started === b[at].started))

// Whether a run stands where another one does: in the same comment, or after the same answer. An
// older server doesn't say what it follows.
const isAt = (run: RunInfo, discussion?: string, after?: string) =>
  talk(run) === discussion && (!!run.threadId || after === undefined || (parentOf(run) ?? after) === after)

/**
 * The state of the assistant for every note: unsent text, chats, the messages
 * on their way. It lives as long as the mounted workspace, not the active note,
 * so every late change is addressed by the IDs of its note and conversation.
 * A chat without a note has the same under its key (ownChat.ts).
 */
export class Book {
  /** The cursor and undo history of each unsent prompt while its field is not on the page. */
  readonly promptStates = new Map<string, EditorState>()
  /** What is said into the fields. */
  readonly dictation = new Dictation()
  private pages = new Map<string, PageState>()
  // Parts that were taken out of an unsent message. An undo can bring their labels back.
  private takenOut = new Map<string, Passage[]>()
  private listeners = new Set<() => void>()
  // The text each page's drafts refer to.
  private texts = new Map<string, string>()
  private shown = ''
  /** The page of the chat that the owner sees or gets with the message field. */
  chat = ''
  // Pages whose open chat stays as it is. Until then, it is the one where something happens.
  private chosen = new Set<string>()
  // Last settled message the owner saw in each note's chat, and when the chat was closed after it.
  private seen = new Map<string, { conversationId: string; lastMessageId: string; closedAt?: number }>()
  // The end of the changes that are being made.
  private changing: Promise<unknown> = Promise.resolve()
  private visit = 0
  private mounted = true
  private history?: AbortController
  private readonly handover = new Handover(this)
  /** What this browser still has to tell the server about the changes of answers. */
  readonly debts = new Debts(this)
  constructor(public props: AssistantProps) {}

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  get(id: string) {
    return this.pages.get(id) ?? emptyPage
  }
  set(id: string, delta: Partial<PageState>) {
    if (!this.mounted) return
    const before = this.get(id)
    const page = { ...before, ...delta }
    this.pages.set(id, page)
    this.changed()
    if (page.drafts.queue !== before.drafts.queue || !sameRuns(page.running, before.running))
      void this.handover.update(id)
  }
  get isMounted() {
    return this.mounted
  }
  private changed() {
    for (const listener of this.listeners) listener()
  }
  connect() {
    this.mounted = true
    const { session } = this.props
    // Until December 2026, a chat could have an icon of its own on each device.
    if (session.trusted) void dropPrivate(session, 'chat-icons:').catch(() => {})
    return () => {
      this.mounted = false
      this.stop(left)
      this.dictation.close()
    }
  }
  /**
   * Ends everything that involves the assistant. A comment is still saved. With
   * `left` as the reason, the answers go on without this page.
   */
  stop(reason?: DOMException) {
    this.history?.abort()
    this.history = undefined
    for (const { running } of this.pages.values()) {
      for (const pending of running) if (pending.ai) pending.controller.abort(reason)
    }
  }
  /** Makes changes only after those of other answers, which can have the same files. */
  async inTurn<T>(signal: AbortSignal, change: () => Promise<T>): Promise<T> {
    const before = this.changing
    const mine = abortable(before, signal).then(change)
    // Who gives up waiting must not let the next one start before those that came first.
    this.changing = Promise.allSettled([before, mine])
    return mine
  }

  /**
   * Shows a page and loads what belongs to it. Also called for the page on
   * screen, when its server or AI becomes available. Only another page ends
   * the visit that lets a run change this one.
   */
  open(id: string) {
    if (id !== this.shown) {
      this.visit++
      this.shown = id
      if (id && !chatOf(id)) this.chatOpened(id)
    }
    return this.load(id)
  }
  /**
   * Gives the workspace for as long as the app itself makes the changes of an answer, where the
   * owner can undo them: until this note is left, or while the chat is still there beside another
   * one. After that, the server makes them.
   */
  visiting(note?: string, chat?: string) {
    // Such a message changes no text that somebody could be in the middle of.
    if (!note) return () => (this.mounted ? this.props : undefined)
    const { visit } = this
    return () => {
      const stays = visit === this.visit && this.props.vault.doc?.id === note
      return this.mounted && (stays || this.chat === chat) ? this.props : undefined
    }
  }
  /** Loads what belongs to a page. */
  async load(id: string): Promise<void> {
    if (!id || this.get(id).loading) return
    const { draftsLoaded, historyLoaded } = this.get(id)
    const history = this.props.preferences.enabled && !historyLoaded
    if (!draftsLoaded || history) {
      this.set(id, { loading: true })
      const { session } = this.props
      let read = true
      if (session.trusted) {
        try {
          const [stored, conversations] = await Promise.all([
            draftsLoaded ? undefined : readPrivate(session, 'drafts', id),
            history ? readPrivate(session, 'chat', id) : undefined,
          ])
          const page = this.get(id)
          // What waited when the app was closed goes out only when the owner says so,
          // or after an answer that is still on its way.
          if (stored?.queue?.length) this.handover.came(id)
          if (stored) {
            const { queue, ...drafts } = readDrafts(stored)
            const held = queue.map((message) => ({ ...message, held: true }))
            this.set(id, { drafts: joinDrafts({ ...drafts, queue: held }, page.drafts) })
          }
          if (page.drafts !== emptyPage.drafts) this.persistDrafts(id)
          if (conversations && page.conversations === emptyPage.conversations) this.show(id, conversations)
        } catch (error) {
          // The next visit tries again. Until then, nothing is stored over what is there.
          read = false
          this.props.onError(errorMessage(error))
        }
      }
      this.set(id, { loading: false, draftsLoaded: draftsLoaded || read, historyLoaded: read && history })
      // AI may have been enabled while the comment drafts were loading.
      if (read && !history && this.props.preferences.enabled) return this.load(id)
    }
    if (this.props.preferences.enabled) await this.refresh(id)
  }
  /**
   * Gets the page's chats from the server, and what answers to comments changed. A message
   * that was answered, but only there, stays on its way until its chat is here.
   */
  async refresh(id: string, answered?: Pending) {
    await this.getChats(id, answered)
    if (answered) this.over(id, answered)
  }
  private async getChats(id: string, answered?: Pending): Promise<void> {
    if (!this.mounted || !this.props.preferences.enabled) return
    const { vault } = this.props
    const start = this.get(id)
    const own = chatOf(id)
    // The chat of a note or folder can show beside another note.
    const note = vault.doc?.id === id ? vault.doc : vault.entries.find((entry) => entry.id === id)
    if (!own && (!note?.revision || note.deleted || vault.restoring)) return
    if (!vault.online || vault.expired || start.loading) return
    this.history ??= new AbortController()
    const { signal } = this.history
    if (start.asking === undefined) this.set(id, { asking: true })
    const asked = Date.now()
    try {
      const [chats, edits, did] = own
        ? [[await getChat(own, signal)].filter(({ messages }) => messages.length), {}, {}]
        : note?.kind === 'folder'
          ? [await getConversations(id, signal), {}, {}]
          : await Promise.all([
              getConversations(id, signal),
              getEdits(id, signal),
              getCommentActivity(id, signal),
            ])
      const conversations = chats ?? []
      const page = this.get(id)
      if (signal.aborted) return
      // Something happened here meanwhile, which this may not have yet.
      if (page.conversations !== start.conversations) return await this.getChats(id, answered)
      this.set(id, { historyError: '', edits: { ...edits, ...page.edits }, did: { ...did, ...page.did } })
      for (const { remembered, at } of conversations.flatMap(({ messages }) => messages))
        noteRemembered(remembered, { at, asked })
      if (answered) this.over(id, answered, conversations)
      this.show(id, conversations)
      this.persist('chat', id, conversations)
      await this.resume(id, signal)
    } catch (error) {
      if (!signal.aborted) this.set(id, { historyError: errorMessage(error) })
    } finally {
      if (this.get(id).asking) this.set(id, { asking: false })
    }
  }
  /**
   * Shows a message on its way, and in which version of its chat it is. Where the owner looks at
   * another version, that stays.
   */
  begin(id: string, pending: Pending, delta: Partial<PageState> = {}) {
    const page = this.get(id)
    const { conversationId: chat, after, was, user } = pending
    let { ends } = page
    if (chat && was) ends = { ...ends, [chat]: user.id }
    else if (chat && !ends[chat] && this.chosen.has(id)) {
      const { messages, last } = shownChat(page, chat)
      const end = messages.findLast(({ author }) => author === 'user')
      if (last !== after) ends = { ...ends, [chat]: end?.id }
    }
    this.set(id, { ...delta, ends, running: [...this.without(id, pending), pending] })
  }
  /** Shows how far a message is, unless it is over. */
  progress(id: string, pending: Pending) {
    const { running } = this.get(id)
    const at = running.findIndex(({ controller }) => controller === pending.controller)
    if (at >= 0) this.set(id, { running: running.with(at, pending) })
  }
  isRunning(id: string, { controller }: Pending) {
    return this.get(id).running.some((pending) => pending.controller === controller)
  }
  private without(id: string, { controller }: Pending) {
    return this.get(id).running.filter((pending) => pending.controller !== controller)
  }
  /**
   * Whether the question stays in its chat without an answer: when it failed, and there are other
   * versions of it. Otherwise it goes back to where it was written.
   */
  remains(id: string, pending: Pending) {
    const page = { ...this.get(id), running: this.without(id, pending) }
    return !!pending.conversationId && treeOf(page, pending.conversationId).has(pending.user.id)
  }
  /**
   * Ends a message. The owner still has to read what came of it, unless they stopped it.
   * Chats that have the answer show in the same step.
   */
  over(id: string, pending: Pending, conversations = this.get(id).conversations) {
    if (!this.isRunning(id, pending)) return
    const { conversationId: chat, controller, user, was } = pending
    const running = this.without(id, pending)
    let { ends, unread } = this.get(id)
    if (chat) {
      const tree = treeOf({ ...this.get(id), running, conversations }, chat)
      if (ends[chat] === user.id && !tree.has(user.id)) ends = { ...ends, [chat]: was }
      if (!controller.signal.aborted) unread = [...unread, { chat, question: user.id }]
    }
    this.set(id, { running, conversations, ends, unread })
  }
  /** Lets what waits for an answer stay where it is, because that failed, was stopped or needs a look. */
  hold(id: string, pending: Pending, answered: boolean) {
    const { conversationId: chat, after } = pending
    if (!chat) return
    const answer = answerId(pending)
    const place = answered || this.remains(id, pending) ? answer : after
    const waits = waiting(this.get(id), chat, answer)
    this.requeue(id, (message) =>
      waits.includes(message) ? { ...message, held: true, after: place } : message,
    )
  }
  /** Lets what waits after this answer go out again. */
  release(id: string, chat: string, answer?: string) {
    const waits = waiting(this.get(id), chat, answer).filter(({ held }) => held)
    this.requeue(id, (message) => (waits.includes(message) ? { ...message, held: undefined } : message))
  }
  private requeue(id: string, change: (message: Waiting) => Waiting) {
    const { queue } = this.get(id).drafts
    const next = queue.map(change)
    if (next.some((message, at) => message !== queue[at])) this.drafts(id, { queue: next })
  }
  /** Shows the answers that go on without this page, or why some failed. */
  private async resume(id: string, signal: AbortSignal) {
    const before = this.get(id).running.map(answerId)
    const runs = await getRuns(signal)
    for (const [pageId, page] of this.pages) {
      if (!page.failed.length) continue
      const failed = page.failed.filter((run) => runs.some((other) => other.id === run.id && other.error))
      if (failed.length < page.failed.length) this.set(pageId, { failed })
    }
    let shows = false
    const show = ({ conversationId }: RunInfo) => {
      if (!shows && !this.chosen.has(id)) this.set(id, { conversationId })
      shows = true
    }
    for (const info of runs) {
      if (signal.aborted || pageOf(info) !== id) continue
      if (info.newPicture) {
        if (info.error) this.unpainted(info)
        continue
      }
      const answer = `${info.id}-ai`
      // This page follows it, or did so until a moment ago.
      if (before.includes(answer) || this.get(id).running.some((pending) => answerId(pending) === answer))
        continue
      // The page was closed before it knew that the server has this message.
      this.unqueue(id, info.id, ...(info.joined ?? []))
      if (!info.error) {
        if (!info.threadId) show(info)
        void adopt(this, id, info).then((answered) =>
          answered && info.conversationId ? this.go(id, info.conversationId) : undefined,
        )
        continue
      }
      const page = this.get(id)
      if (page.failed.some((run) => run.id === info.id)) continue
      this.failed(id, info)
      const later = (at: string) => Date.parse(at) > Date.parse(info.at)
      const old =
        page.running.some(({ conversationId }) => conversationId) ||
        page.conversations.some((chat) => chat.messages.some((message) => later(message.at)))
      // It is the last that happened here, so the owner should see it first.
      if (info.threadId || old) continue
      show(info)
      if (
        isBlank(page.drafts.prompt) &&
        this.get(id).conversationId === info.conversationId &&
        !treeOf(this.get(id)).has(questionOf(info).id)
      )
        this.prompt(id, { text: info.prompt, passages: info.passages, failed: info.id })
    }
    this.chosen.add(id)
  }
  /** Tells why a picture did not come into the note, once. */
  private unpainted({ id, prompt, error }: RunInfo) {
    this.props.onError(`There is no picture for “${titleOf(prompt)}”. ${error}`)
    void stopRun(id).catch(() => {})
  }
  /** Keeps a run that failed. Only the last one in a comment, or after the same answer, can go on. */
  failed(id: string, info: RunInfo) {
    const others = this.get(id).failed.filter(
      (run) => run.id !== info.id && !isAt(run, talk(info), parentOf(info)),
    )
    this.set(id, { failed: [...others, info] })
  }
  /** Forgets the run that failed there. The server does the same with the next message. */
  settled(id: string, discussion: string, after?: string) {
    const { failed } = this.get(id)
    const others = failed.filter((run) => !isAt(run, discussion, after))
    if (others.length < failed.length) this.set(id, { failed: others })
  }
  /** Lets a run that failed go on from where it was. */
  async goOn(id: string, info: RunInfo) {
    const pending = pendingRun(info)
    const question = pending.user.id
    const { conversationId: chat } = pending
    if (chat) pending.after ??= shownChat(this.get(id), chat).last ?? ''
    // It is on its way at once. A second press does nothing, and a new message waits for it.
    if (this.get(id).running.some(({ user }) => user.id === question)) return
    const discussion = talk(info)!
    this.begin(id, pending)
    let failure: unknown
    try {
      await continueRun(info.id)
    } catch (error) {
      failure = error
    }
    // The chat was deleted meanwhile.
    if (!this.isRunning(id, pending)) return
    if (!failure || statusOf(failure) === 404) this.settled(id, discussion, pending.after)
    if (failure) {
      this.setError(id, discussion, errorMessage(failure), question)
      this.hold(id, pending, false)
      return this.set(id, { running: this.without(id, pending) })
    }
    if ((await adopt(this, id, info, pending)) && pending.conversationId)
      await this.go(id, pending.conversationId)
  }
  /** Removes a message that came back without an answer, because its run goes on. */
  goesOn(id: string, { id: run, prompt: text }: RunInfo) {
    const { prompt, queue } = this.get(id).drafts
    const rest = queue.filter(({ failed }) => failed !== run)
    if (rest.length < queue.length) this.drafts(id, { queue: rest })
    // What the owner changed in it is a new message.
    if (prompt.failed === run && prompt.text === text)
      this.prompt(id, { text: '', passages: undefined, failed: undefined })
  }
  private show(id: string, conversations: Conversation[]) {
    const fresh = !chatOf(id) && isFreshChat(id)
    const { conversationId = chatOf(id) ?? (fresh ? undefined : conversations[0]?.id) } = this.get(id)
    this.set(id, { conversations, conversationId })
    const answered = conversations.flatMap(({ messages }) =>
      messages.flatMap((message) => [message.id.replace(/-user$/, ''), ...(message.joined ?? [])]),
    )
    this.unqueue(id, ...answered)
  }
  private persist<Name extends NotePrivate>(name: Name, id: string, value: PagePrivates[Name] | undefined) {
    const { session, onError } = this.props
    if (this.mounted && session.trusted) {
      void writePrivate(session, name, id, value).catch((error) =>
        onError(`Could not save assistant data locally: ${error.message}`),
      )
    }
  }

  private persistDrafts(id: string) {
    this.persist('drafts', id, { ...this.get(id).drafts, version: draftsVersion })
  }
  private drafts(id: string, delta: Partial<Drafts>) {
    this.set(id, { drafts: { ...this.get(id).drafts, ...delta } })
    // Until the stored drafts are read, this would replace them.
    if (this.get(id).draftsLoaded) this.persistDrafts(id)
  }
  /** Tells all drafts that point into a note about its text, whenever that changed. */
  follow({ id, text }: Document) {
    const before = this.texts.get(id)
    if (before === text) return
    this.texts.set(id, text)
    if (before === undefined) return
    for (const [key, { drafts }] of this.pages) {
      const moved = followText(drafts, before, text, id, key)
      if (moved !== drafts) this.drafts(key, moved)
    }
  }
  prompt(id: string, patch: Partial<PromptDraft>) {
    this.drafts(id, { prompt: { ...this.get(id).drafts.prompt, ...patch } })
  }
  /** Notes what is typed. */
  type(id: string, text: string, note?: Document) {
    const { passages } = this.get(id).drafts.prompt
    const known = text.includes('@')
      ? [...findParts(this.takenOut.get(id) ?? [], id, note), ...this.parts(id, note)]
      : []
    this.prompt(id, passages || known.length ? retyped(passages, text, known) : { text })
  }
  /**
   * The parts of the open chat, each with the last place that had its label. Those of the note
   * that is open are where their words are now.
   */
  parts(id: string, note?: Document) {
    const parts = new Map(chatParts(this.get(id)).map((part) => [partKey(part), part]))
    return findParts([...parts.values()], id, note)
  }
  /** Adds a part to the unsent message, and gives it with its number. */
  addPart(id: string, part: Quoted, note?: Document) {
    const { prompt } = this.get(id).drafts
    const { passage, passages } = addPart(part, prompt.passages, this.parts(id, note))
    this.prompt(id, { passages })
    return passage
  }
  /** Takes a part out of the unsent message. The field does the same with its labels. */
  removePart(id: string, part: Passage) {
    const { passages } = this.get(id).drafts.prompt
    const others = (parts: Passage[] = []) => parts.filter((one) => partKey(one) !== partKey(part))
    this.takenOut.set(id, [...others(this.takenOut.get(id)), part])
    this.prompt(id, { passages: others(passages) })
  }
  /** Keeps an unsent comment or reply. */
  input(id: string, threadId: string, text: string) {
    this.drafts(id, { inputs: { ...this.get(id).drafts.inputs, [threadId]: { text } } })
  }
  /** Puts a request into its field again, before what is typed there by now. */
  reuse(id: string, request: PromptDraft, threadId?: string) {
    const { prompt, inputs } = this.get(id).drafts
    const typed = threadId ? (inputs[threadId] ?? { text: '' }) : prompt
    if (typed.text.startsWith(request.text)) return
    const joined = joinPrompts(request, typed)
    if (threadId) this.input(id, threadId, joined.text)
    else this.prompt(id, joined)
  }
  /** Adds what was said into a field that is no longer on the page. */
  said(id: string, words: string, threadId?: string) {
    const { prompt, inputs } = this.get(id).drafts
    const before = threadId ? (inputs[threadId]?.text ?? '') : prompt.text
    const text = before + spaced(before, words, '')
    if (threadId) this.input(id, threadId, text)
    else this.prompt(id, { text })
  }
  /** Starts a comment on a passage, or moves the unsent one there. Gives its ID. */
  newThread(doc: Document, range: SourceRange, moving?: string) {
    const { comments } = this.get(doc.id).drafts
    const index = comments.findIndex((t) => (moving ? t.id === moving : samePart(t, range)))
    const id = comments[index]?.id ?? crypto.randomUUID()
    const thread: Thread = {
      ...anchor(doc, range),
      id,
      updatedAt: new Date().toISOString(),
      messages: [],
      status: 'open',
    }
    this.drafts(doc.id, { comments: index < 0 ? [...comments, thread] : comments.with(index, thread) })
    return id
  }
  /** Forgets what is unsent on a thread. */
  discard(id: string, threadId: string) {
    const { comments, inputs } = this.get(id).drafts
    const { [threadId]: removed, ...rest } = inputs
    this.drafts(id, { inputs: rest, comments: comments.filter((t) => t.id !== threadId) })
  }

  /** Opens another chat, or a new one. The unsent prompt belongs to the page and stays. */
  selectChat(id: string, conversationId: string = crypto.randomUUID()) {
    const { conversationId: before } = this.get(id)
    this.chosen.add(id)
    this.seen.delete(id)
    this.set(id, { conversationId })
    if (before && before !== conversationId) this.setError(id, before, '')
    // This chat can have the same numbers for something else.
    const page = this.get(id)
    const { prompt } = page.drafts
    const fitting = renumber(prompt, chatParts(page))
    if (fitting !== prompt) this.drafts(id, { prompt: fitting })
  }
  /** The open chat's last message when nothing is running, unread, queued or failed in it. */
  private settledChat(id: string) {
    const page = this.get(id)
    const chat = conversation(page)
    const lastMessageId = chat?.messages.at(-1)?.id
    if (!chat || !lastMessageId) return
    if (chatPending(page) || isUnread(page) || waiting(page).length || failure(page)) return
    return { conversationId: chat.id, lastMessageId }
  }
  /** Notes that the owner has seen the latest settled message of this note's chat. */
  chatSeen(id: string) {
    const current = this.settledChat(id)
    if (!current) return
    const before = this.seen.get(id)
    if (
      before &&
      before.conversationId === current.conversationId &&
      before.lastMessageId === current.lastMessageId &&
      before.closedAt === undefined
    )
      return
    this.seen.set(id, current)
  }
  /**
   * Notes that this note's chat closed. Only a chat whose last message was seen, with nothing
   * running, queued or drafted, starts the grace timer before reopening begins a new chat.
   */
  chatClosed(id: string) {
    const entry = this.seen.get(id)
    if (!entry || entry.closedAt !== undefined) return
    const current = this.settledChat(id)
    if (
      current &&
      current.conversationId === entry.conversationId &&
      current.lastMessageId === entry.lastMessageId &&
      isBlank(this.get(id).drafts.prompt)
    )
      entry.closedAt = Date.now()
    else this.seen.delete(id)
  }
  /**
   * Called when this note's chat opens (or the note is reopened). Starts a fresh chat if the mode
   * is on, the owner saw the last message, and the chat stayed closed past the grace delay.
   */
  chatOpened(id: string) {
    const entry = this.seen.get(id)
    if (!entry || entry.closedAt === undefined) return false
    const elapsed = Date.now() - entry.closedAt
    entry.closedAt = undefined
    if (!isFreshChat(id) || elapsed < FRESH_CHAT_DELAY_MS) return false
    const current = this.settledChat(id)
    if (
      !current ||
      current.conversationId !== entry.conversationId ||
      current.lastMessageId !== entry.lastMessageId
    )
      return false
    this.selectChat(id)
    return true
  }
  /** Shows the version of a chat that ends with this question, or its newest one. */
  showVersion(id: string, conversationId: string, end?: string) {
    this.set(id, { ends: { ...this.get(id).ends, [conversationId]: end } })
  }
  /** Opens or closes the list of what the assistant did for an answer. */
  unfold(id: string, answer: string, open: boolean) {
    this.set(id, { unfolded: { ...this.get(id).unfolded, [answer]: open } })
  }
  /** Adds an answered prompt to its chat, which becomes the first one. */
  addTurn(id: string, conversationId: string, { after, ...question }: ChatMessage, answer: ChatMessage) {
    const { conversations } = this.get(id)
    const chat = conversations.find((c) => c.id === conversationId)
    const before = chat?.messages ?? []
    const at = before.findIndex(({ id }) => id === question.id)
    // Another message can have got its answer first. Then this one does not follow the last one.
    const asked = at < 0 && after !== (before.at(-1)?.id ?? '') ? { ...question, after } : question
    const messages =
      at < 0
        ? [...before, asked, answer]
        : // The server was faster.
          before.toSpliced(at, 2, { ...question, after: before[at].after }, answer)
    const next = [
      { ...chat, id: conversationId, messages },
      ...conversations.filter((c) => c.id !== conversationId),
    ]
    this.set(id, { conversations: next })
    this.persist('chat', id, next)
  }
  /** Keeps a new summary with the last message that it stands for. */
  compacted(
    id: string,
    conversationId: string | undefined,
    { messageId, summary, contextUsed, contextLimit, cost, soFar }: Compacted,
  ) {
    const conversations = this.get(id).conversations.map((chat) =>
      chat.id === conversationId
        ? {
            ...chat,
            messages: chat.messages.map((m) =>
              m.id === messageId
                ? {
                    ...m,
                    summary,
                    ...(contextUsed !== undefined && { contextUsed }),
                    ...(contextLimit !== undefined && { contextLimit }),
                    ...(cost !== undefined && { cost }),
                    ...(soFar !== undefined && { soFar }),
                  }
                : m,
            ),
          }
        : chat,
    )
    this.set(id, { conversations })
    this.persist('chat', id, conversations)
  }
  /** Adds a chat that the server has made. */
  addChat(id: string, chat: Conversation) {
    const { conversations } = this.get(id)
    const next = [chat, ...conversations.filter((other) => other.id !== chat.id)]
    this.set(id, { conversations: next })
    this.persist('chat', id, next)
  }
  /** Shows the new name of a chat before the server is asked for it again. */
  named(id: string, conversationId: string, title: string) {
    const conversations = this.get(id).conversations.map((chat) =>
      chat.id === conversationId ? { ...chat, title } : chat,
    )
    this.set(id, { conversations })
    this.persist('chat', id, conversations)
  }
  /** Forgets a chat that was deleted, with what is unsent if it has no note. */
  forget(id: string, conversationId: string) {
    const page = this.get(id)
    if (chatOf(id)) {
      for (const { controller } of page.running) controller.abort(left)
      // Its page can still be open. What is written there from now on starts a new chat.
      this.pages.set(id, {
        ...emptyPage,
        conversationId,
        draftsLoaded: true,
        historyLoaded: true,
        asking: false,
      })
      this.promptStates.delete(id)
      for (const name of notePrivates) this.persist(name, id, undefined)
      return this.changed()
    }
    const isThere = (pending: Pending) => pending.conversationId === conversationId
    for (const { controller } of page.running.filter(isThere)) controller.abort(left)
    const others = (chats: Conversation[]) => chats.filter((chat) => chat.id !== conversationId)
    // What still waits there must not bring the chat back.
    const elsewhere = (queue: Waiting[]) =>
      queue.filter((message) => message.conversationId !== conversationId)
    if (page.conversationId === conversationId) this.selectChat(id)
    this.set(id, {
      running: page.running.filter((pending) => !isThere(pending)),
      unread: page.unread.filter(({ chat }) => chat !== conversationId),
      conversations: others(page.conversations),
      failed: page.failed.filter((run) => talk(run) !== conversationId),
    })
    this.drafts(id, { queue: elsewhere(page.drafts.queue) })
    if (page.historyLoaded) return this.persist('chat', id, others(page.conversations))
    // The note was not open yet. The device can know more about it.
    const { session } = this.props
    if (!session.trusted) return
    void readPrivate(session, 'chat', id).then(
      (stored) => stored && this.persist('chat', id, others(stored)),
      () => {},
    )
    if (page.draftsLoaded) return
    void readPrivate(session, 'drafts', id).then(
      (stored) => stored?.queue && this.persist('drafts', id, { ...stored, queue: elsewhere(stored.queue) }),
      () => {},
    )
  }
  /** The chats where the owner has something to read or to answer, which the one with the message field doesn't show. */
  news(open = '') {
    const asks = ({ question }: Pending) => !!question
    return [...new Set(this.unseen(open, asks).flatMap(({ chat, is }) => (is === 'works' ? [] : chat)))]
  }
  /** The same, and where the assistant works, without what the chat on the page with this key shows. */
  elsewhere(open: string): ChatElsewhere[] {
    return this.unseen(open, waits)
  }
  private unseen(open: string, asks: (pending: Pending) => boolean) {
    return [...this.pages].flatMap(([key, page]) => {
      const all: ChatElsewhere[] = page.unread.map((one) => ({ key, ...one, is: 'news' }))
      for (const pending of page.running) {
        const { conversationId: chat, user } = pending
        if (chat) all.push({ key, chat, question: user.id, is: asks(pending) ? 'asks' : 'works' })
      }
      const shows = ({ chat, question }: ChatElsewhere) =>
        key === open && chat === page.conversationId && !isHidden(page, question)
      return all.filter((one) => !shows(one))
    })
  }
  /** Notes that the owner has read the open chat as it shows. */
  read(id: string) {
    const page = this.get(id)
    if (!isUnread(page)) return
    const unread = page.unread.filter(
      ({ chat, question }) => chat !== page.conversationId || isHidden(page, question),
    )
    this.set(id, { unread })
  }

  /** What went wrong in a thread or a chat, and with which message of it. Empty when nothing did. */
  setError(id: string, key: string, text: string, message?: string) {
    const { errors, about } = this.get(id)
    this.set(id, { errors: { ...errors, [key]: text }, about: { ...about, [key]: message } })
  }
  /** Clears stale errors across loaded pages, e.g. after updating AI credentials or models. */
  clearErrors() {
    let dirty = false
    for (const [id, page] of this.pages) {
      if (!Object.values(page.errors).some(Boolean) && !page.historyError) continue
      this.pages.set(id, { ...page, errors: {}, historyError: '' })
      dirty = true
    }
    if (dirty) this.changed()
  }
  /** Keeps what the assistant did for an answer to a comment, and what it changed in the note. */
  addWork(
    id: string,
    answerId: string,
    { activity, edits }: { activity?: Activity[]; edits: ProposedEdit[] },
  ) {
    const page = this.get(id)
    this.set(id, {
      ...(edits.length && { edits: { ...page.edits, [answerId]: edits } }),
      ...(activity?.length && { did: { ...page.did, [answerId]: activity } }),
    })
  }
  /** The request of a thread or a conversation whose edits no longer fit the note, to send it again. */
  setMissed(id: string, key: string, request?: PromptDraft, message?: string) {
    const { missed, about } = this.get(id)
    this.set(id, { missed: { ...missed, [key]: request }, about: { ...about, [key]: message } })
  }

  /** What the owner has beside a chat, which its next message is about. */
  private around(id: string): Pick<Waiting, 'page' | 'open'> {
    const note = openNote(this.props)?.id
    const { file } = this.props
    return { page: note === id ? undefined : note, open: openFileNow() ?? (file ? { id: file } : undefined) }
  }
  /** Sends what is in the prompt field, or lets it wait for the answer before it. */
  async send(id: string) {
    const question = asked(this.get(id))
    if (question) return this.reply(id, question)
    const { drafts, conversationId = chatOf(id) ?? crypto.randomUUID() } = this.get(id)
    const after = shownChat(this.get(id)).last
    const { prompt, queue, place = queue.length } = drafts
    const { failed, ...written } = prompt
    const { model, reasoningEffort } = prompt
    const message = { ...written, id: crypto.randomUUID(), conversationId, after, ...this.around(id) }
    this.chosen.add(id)
    this.seen.delete(id)
    this.set(id, { conversationId })
    this.drafts(id, {
      // The next prompt keeps only explicit choices, so that a chat follows
      // changes to the workspace's defaults.
      prompt: { text: '', model, reasoningEffort },
      queue: queue.toSpliced(place, 0, message),
      place: undefined,
    })
    this.takenOut.delete(id)
    this.release(id, conversationId)
    await this.go(id, conversationId)
  }
  /** Answers a question of the assistant with what is in the prompt field. */
  private async reply(id: string, question: AskedOwner) {
    const { prompt } = this.get(id).drafts
    const { text, passages } = prompt
    this.prompt(id, { text: '', passages: undefined, failed: undefined })
    if (!(await question.answer({ words: inWords(text, passages, this.props.vault.entries) })))
      this.reuse(id, prompt)
  }
  /**
   * Sends the messages of a chat that can go out as one, and after its answer those that came
   * meanwhile. Those in another version of the chat don't wait for it.
   */
  private async go(id: string, chat: string, alone = false) {
    for (;;) {
      const page = this.get(id)
      const list = ready(page, chat)
      if (!list.length) return
      const { message, joined } = together(this.props, id, alone ? list.slice(0, 1) : list)
      alone = false
      const after = placeOf(page, message)
      const failed = page.failed.find((run) => `${run.id}-ai` === after)
      const sent = failed
        ? this.replace(
            id,
            questionOf(failed),
            { ...this.withFailed(failed, message), joined },
            parentOf(failed),
          )
        : submit(this, id, { ...message, joined, after })
      if (await sent) continue
      return this.requeue(id, (one) => (joined.includes(one.id) ? { ...one, held: true } : one))
    }
  }
  /** What is written after a question without an answer goes out together with it. */
  private withFailed({ prompt: text, passages, pageId: page }: RunInfo, message: Waiting): Waiting {
    return { ...joinWaiting({ ...message, text, passages, page }, message), id: message.id }
  }
  /** Sends a message as another version of one. What waits for the answer to one that failed follows it. */
  private replace(id: string, was: ChatMessage, message: Prompt, after = '') {
    const { conversationId: chat } = message
    const waits = this.get(id).failed.some((run) => questionOf(run).id === was.id)
      ? waiting(this.get(id), chat, answerTo(was.id)).filter((one) => !message.joined?.includes(one.id))
      : []
    const sent = submit(this, id, { ...message, after, was })
    this.requeue(id, (one) =>
      waits.includes(one) ? { ...one, after: `${message.id}-ai`, held: undefined } : one,
    )
    return sent
  }
  /** Sends a message once more, maybe changed, about the same note. Both versions stay in the chat. */
  async again(id: string, was: ChatMessage, { text, passages }: Written, after: string) {
    const { conversationId, drafts } = this.get(id)
    const { model, reasoningEffort } = drafts.prompt
    const { open } = this.around(id)
    const page = this.props.vault.entries.find((entry) => entry.id === was.pageId && !entry.deleted)?.id
    const message = { id: crypto.randomUUID(), conversationId: conversationId!, text, passages, page, open }
    if (await this.replace(id, was, { ...message, model, reasoningEffort }, after))
      await this.go(id, conversationId!)
  }
  /** Sends the unsent comment on a thread. */
  comment(id: string, comment: Comment) {
    return submit(this, id, comment)
  }
  /** Sends a message that waits right away, into the running work if there is some. */
  async sendNow(id: string, message: Waiting) {
    const page = this.get(id)
    const pending = waitsFor(page, message)
    const question = asked(page)
    if (question && pending === chatPending(page)) {
      if (await question.answer({ words: inWords(message.text, message.passages, this.props.vault.entries) }))
        this.unqueue(id, message.id)
      return
    }
    if (pending) {
      try {
        await addToRun(pending.user.id.replace(/-user$/, ''), { id: message.id, prompt: message.text })
        return this.unqueue(id, message.id)
      } catch (error) {
        // The answer is there already. Then the message goes out next.
        if (statusOf(error) !== 409) return this.props.onError(errorMessage(error))
      }
      // The owner took it back meanwhile.
      if (!this.get(id).drafts.queue.some((other) => other.id === message.id)) return
    }
    this.unqueue(id, message.id)
    const first = { ...message, held: undefined }
    this.drafts(id, { queue: [first, ...this.get(id).drafts.queue] })
    this.release(id, message.conversationId, placeOf(this.get(id), message))
    await this.go(id, message.conversationId, true)
  }
  /** Removes messages from those that wait. */
  unqueue(id: string, ...ids: string[]) {
    const { queue } = this.get(id).drafts
    const rest = queue.filter((message) => !ids.includes(message.id))
    if (rest.length < queue.length) this.drafts(id, { queue: rest })
  }
  /** Takes a message that waits back into the field. What is there waits instead. */
  change(id: string, message: Waiting) {
    const { prompt, queue, place } = this.get(id).drafts
    const { id: sent, conversationId, after, held, ...draft } = message
    const at = queue.indexOf(message)
    if (at < 0) return
    const other = { ...prompt, id: crypto.randomUUID(), conversationId, after, held, ...this.around(id) }
    const all = !isBlank(prompt) ? queue.toSpliced(place ?? at, 0, other) : queue
    const rest = all.filter((waits) => waits !== message)
    this.drafts(id, { prompt: draft, queue: rest, place: all.indexOf(message) })
  }
  /** Gives a message back that got no answer: to where it was changed, or to the field. */
  back(id: string, { id: sent, joined = [sent], conversationId, after, was, held, ...draft }: Prompt) {
    const page = this.get(id)
    const shows = page.conversationId === conversationId && !isHidden(page, `${sent}-user`)
    if (was && treeOf(page, conversationId).has(was.id)) {
      const { text, passages } = draft
      if (!isChanged(was, draft)) return
      // The owner can be changing another message by now.
      if (!page.editing || page.editing.id === was.id)
        return this.set(id, { editing: { id: was.id, text, passages } })
    }
    const { prompt, queue } = this.get(id).drafts
    const rest = queue.filter((message) => !joined.includes(message.id))
    const message = { ...draft, failed: sent }
    // It can go out again only as another one. The field belongs to the open chat.
    if (!isBlank(prompt) || !shows) {
      const waits = { ...message, id: crypto.randomUUID(), conversationId, after, held: true }
      this.drafts(id, { queue: [waits, ...rest] })
    } else this.drafts(id, { prompt: message, queue: rest, place: 0 })
  }
}
