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
  joinDrafts,
  joinPrompts,
  readDrafts,
  type Drafts,
  type PromptDraft,
  type Waiting,
} from '../message/drafts'
import { titleOf } from '../../chats/title'
import { Handover, together } from './handover'
import { chatOf, openNote, pageOf } from '../state/ownChat'
import {
  asked,
  chatParts,
  emptyPage,
  following,
  talk,
  type PageState,
  type Pending,
} from '../state/pageState'
import { addPart, inWords, partMentions, renumber, samePart } from '../message/parts'
import type { AskedOwner } from '../answer/Question'
import { readPrivate, writePrivate, type PagePrivates } from '../state/pageStorage'
import { waits } from '../state/steps'
import { adopt, pendingRun, submit, type Comment, type Prompt } from './submit'
import { dropPrivate, notePrivates, type NotePrivate } from '../../sync/storage'
import { Dictation } from '../../voice/dictation'
import { spaced } from '../../voice/placing'
import type { AssistantProps } from '../state/types'

/** A chat that the owner doesn't see: it has an answer to read, asks something, or is at work. */
export interface ChatElsewhere {
  /** The page of the chat. */
  key: string
  chat: string
  is: 'news' | 'asks' | 'works'
}

/**
 * The state of the assistant for every note: unsent text, chats, the message
 * on its way. It lives as long as the mounted workspace, not the active note,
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
  // Pages whose chats changed on the server while a message was on its way here.
  private outdated = new Set<string>()
  private visit = 0
  private mounted = true
  private history?: AbortController
  private readonly handover = new Handover(this)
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
    const { pending } = page
    if (
      page.drafts.queue !== before.drafts.queue ||
      page.paused !== before.paused ||
      page.conversationId !== before.conversationId ||
      pending?.controller !== before.pending?.controller ||
      pending?.started !== before.pending?.started
    )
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
    for (const { pending } of this.pages.values()) {
      if (pending?.ai) pending.controller.abort(reason)
    }
  }

  /**
   * Shows a page and loads what belongs to it. Also called for the page on
   * screen, when its server or AI becomes available. Only another page ends
   * the visit that lets a run change this one.
   */
  open(id: string) {
    if (id !== this.shown) this.visit++
    this.shown = id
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
          if (stored) this.set(id, { drafts: joinDrafts(readDrafts(stored), page.drafts), paused: true })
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
    if (start.pending?.controller !== answered?.controller) return void this.outdated.add(id)
    this.outdated.delete(id)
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
      if (page.conversations !== start.conversations || page.pending?.controller !== answered?.controller)
        return await this.getChats(id, answered)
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
   * Ends a message. The owner still has to read what came of it, unless they stopped it.
   * Chats that have the answer show in the same step.
   */
  over(id: string, { conversationId, controller }: Pending, conversations = this.get(id).conversations) {
    if (this.get(id).pending?.controller !== controller) return
    if (conversationId) this.unread(id, conversationId, !controller.signal.aborted)
    this.set(id, { pending: undefined, conversations })
  }
  /** Gets the page's chats if they changed while a message was on its way. */
  catchUp(id: string) {
    if (this.outdated.has(id)) void this.refresh(id)
  }
  /** Shows an answer that goes on without this page, or why one failed. */
  private async resume(id: string, signal: AbortSignal) {
    const runs = await getRuns(signal)
    for (const [pageId, page] of this.pages) {
      if (!page.failed.length) continue
      const failed = page.failed.filter((run) => runs.some((other) => other.id === run.id && other.error))
      if (failed.length < page.failed.length) this.set(pageId, { failed })
    }
    const show = ({ conversationId }: RunInfo) => {
      if (!this.chosen.has(id)) this.set(id, { conversationId })
    }
    for (const info of runs) {
      if (signal.aborted || pageOf(info) !== id) continue
      if (info.newPicture) {
        if (info.error) this.unpainted(info)
        continue
      }
      if (this.get(id).pending) continue
      // The page was closed before it knew that the server has this message.
      this.unqueue(id, info.id, ...(info.joined ?? []))
      if (!info.error) {
        if (!info.threadId) show(info)
        void adopt(this, id, info).then((answered) =>
          answered ? this.go(id, info.conversationId) : undefined,
        )
        continue
      }
      const page = this.get(id)
      if (page.failed.some((run) => run.id === info.id)) continue
      this.failed(id, info)
      const later = (at: string) => Date.parse(at) > Date.parse(info.at)
      const old = page.conversations.some((chat) => chat.messages.some((message) => later(message.at)))
      // It is the last that happened here, so the owner should see it first.
      if (info.threadId || old) continue
      show(info)
      if (isBlank(page.drafts.prompt) && this.get(id).conversationId === info.conversationId)
        this.prompt(id, { text: info.prompt, passages: info.passages, failed: info.id })
    }
    this.chosen.add(id)
  }
  /** Tells why a picture did not come into the note, once. */
  private unpainted({ id, prompt, error }: RunInfo) {
    this.props.onError(`There is no picture for “${titleOf(prompt)}”. ${error}`)
    void stopRun(id).catch(() => {})
  }
  /** Keeps a run that failed. Only the last one in a chat or a thread can go on. */
  failed(id: string, info: RunInfo) {
    this.set(id, { failed: [...this.get(id).failed.filter((run) => talk(run) !== talk(info)), info] })
  }
  /** Forgets the run that failed in a chat or a thread. The server does the same with the next message. */
  settled(id: string, discussion: string) {
    const { failed } = this.get(id)
    if (failed.some((run) => talk(run) === discussion))
      this.set(id, { failed: failed.filter((run) => talk(run) !== discussion) })
  }
  /** Lets a run that failed go on from where it was. */
  async goOn(id: string, info: RunInfo) {
    if (this.get(id).pending) return
    const discussion = talk(info)!
    // It is on its way at once. A second press does nothing, and a new message waits for it.
    const pending = pendingRun(info)
    this.set(id, { pending })
    let failure: unknown
    try {
      await continueRun(info.id)
    } catch (error) {
      failure = error
    }
    // The chat was deleted meanwhile.
    if (this.get(id).pending?.controller !== pending.controller) return
    if (!failure || statusOf(failure) === 404) this.settled(id, discussion)
    if (failure) {
      this.setError(id, discussion, errorMessage(failure))
      return this.set(id, { pending: undefined, paused: true })
    }
    if (await adopt(this, id, info, pending)) await this.go(id, info.conversationId)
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
    const { conversationId = chatOf(id) ?? conversations[0]?.id } = this.get(id)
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
  /** Notes what is typed. A label that comes back or is pasted brings its part of a note along. */
  type(id: string, text: string, note?: Document) {
    const { passages = [] } = this.get(id).drafts.prompt
    const known = text.includes('@')
      ? [...findParts(this.takenOut.get(id) ?? [], id, note), ...this.parts(id, note)]
      : []
    const missing = new Set(
      partMentions(text, [...known, ...passages])
        .map(({ passage }) => passage)
        .filter((one) => !passages.some((other) => partKey(other) === partKey(one))),
    )
    this.prompt(id, missing.size ? { text, passages: [...passages, ...missing] } : { text })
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
    this.set(id, { conversationId })
    if (before && before !== conversationId) this.setError(id, before, '')
    // This chat can have the same numbers for something else.
    const page = this.get(id)
    const { prompt } = page.drafts
    const fitting = renumber(prompt, chatParts(page))
    if (fitting !== prompt) this.drafts(id, { prompt: fitting })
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
  addTurn(id: string, conversationId: string, question: ChatMessage, answer: ChatMessage) {
    const { conversations, ends } = this.get(id)
    const chat = conversations.find((c) => c.id === conversationId)
    const next = [
      { ...chat, id: conversationId, messages: [...(chat?.messages ?? []), question, answer] },
      ...conversations.filter((c) => c.id !== conversationId),
    ]
    this.set(id, { conversations: next, ends: { ...ends, [conversationId]: undefined } })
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
      page.pending?.controller.abort(left)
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
    if (page.pending?.conversationId === conversationId) {
      page.pending.controller.abort(left)
      this.set(id, { pending: undefined })
    }
    const others = (chats: Conversation[]) => chats.filter((chat) => chat.id !== conversationId)
    // What still waits there must not bring the chat back.
    const elsewhere = (queue: Waiting[]) =>
      queue.filter((message) => message.conversationId !== conversationId)
    if (page.conversationId === conversationId) this.selectChat(id)
    this.unread(id, conversationId, false)
    this.set(id, {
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
  /** The chats where the owner has something to read or to answer, without the one with the message field. */
  news(open = '') {
    return [...this.pages].flatMap(([key, { unread, pending, conversationId }]) => {
      const shown = key === open ? conversationId : undefined
      const asks = pending?.question && pending.conversationId
      const chats = new Set(asks ? [...unread, asks] : unread)
      return [...chats].filter((chat) => chat !== shown)
    })
  }
  /** The same, and where the assistant works, without the chat on the page with this key. */
  elsewhere(open: string): ChatElsewhere[] {
    return [...this.pages].flatMap(([key, { unread, pending, conversationId }]) => {
      const chats: ChatElsewhere[] = unread.map((chat) => ({ key, chat, is: 'news' }))
      const chat = pending?.conversationId
      if (chat) chats.push({ key, chat, is: waits(pending) ? 'asks' : 'works' })
      return chats.filter(({ chat }) => key !== open || chat !== conversationId)
    })
  }
  /** Notes whether the owner still has to read what came in a chat. */
  unread(id: string, conversationId: string, is: boolean) {
    const { unread } = this.get(id)
    if (unread.includes(conversationId) === is) return
    this.set(id, {
      unread: is ? [...unread, conversationId] : unread.filter((chat) => chat !== conversationId),
    })
  }

  /** What went wrong in a thread or a chat. Empty when nothing did. */
  setError(id: string, key: string, text: string) {
    this.set(id, { errors: { ...this.get(id).errors, [key]: text } })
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
  setMissed(id: string, key: string, request?: PromptDraft) {
    this.set(id, { missed: { ...this.get(id).missed, [key]: request } })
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
    const { pending, drafts, conversationId = chatOf(id) ?? crypto.randomUUID() } = this.get(id)
    const { prompt, queue, place = queue.length } = drafts
    const { failed, ...written } = prompt
    const { model, reasoningEffort } = prompt
    const message = { ...written, id: crypto.randomUUID(), conversationId, ...this.around(id) }
    this.chosen.add(id)
    this.set(id, { conversationId })
    this.drafts(id, {
      // The next prompt keeps only explicit choices, so that a chat follows
      // changes to the workspace's defaults.
      prompt: { text: '', model, reasoningEffort },
      queue: queue.toSpliced(place, 0, message),
      place: undefined,
    })
    this.takenOut.delete(id)
    if (!pending) await this.go(id, conversationId)
    else if (this.get(id).paused) this.set(id, { paused: false })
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
   * Sends all messages that wait as one, and after its answer those that came meanwhile.
   * Those of the given chat go first, because its answer has just come.
   */
  private async go(id: string, chat?: string, alone = false) {
    this.set(id, { paused: false })
    for (;;) {
      const page = this.get(id)
      const list = following(page, chat)
      if (!list.length || page.pending || page.paused) return
      const { message, joined } = together(this.props, id, alone ? list.slice(0, 1) : list)
      chat = message.conversationId
      alone = false
      if (!(await submit(this, id, { ...message, joined }))) return this.set(id, { paused: true })
    }
  }
  /** Sends a message once more, maybe with another text, about the same note. Both versions stay in the chat. */
  async again(id: string, was: ChatMessage, text: string, after: string) {
    const { conversationId, drafts } = this.get(id)
    const { model, reasoningEffort } = drafts.prompt
    const { passages } = was
    const { open } = this.around(id)
    const page = this.props.vault.entries.find((entry) => entry.id === was.pageId && !entry.deleted)?.id
    const message = { id: crypto.randomUUID(), conversationId: conversationId!, text, passages, page, open }
    if (await submit(this, id, { ...message, model, reasoningEffort, after, was }))
      await this.go(id, conversationId)
    else this.set(id, { paused: true })
  }
  /** Sends the unsent comment on a thread. */
  async comment(id: string, comment: Comment) {
    const done = await submit(this, id, comment)
    // A message in the chat can have waited for this.
    if (!this.get(id).paused) await this.go(id)
    return done
  }
  /** Sends a message that waits right away, into the running work if there is some. */
  async sendNow(id: string, message: Waiting) {
    const { pending } = this.get(id)
    const question = asked(this.get(id))
    if (question && pending!.conversationId === message.conversationId) {
      if (await question.answer({ words: inWords(message.text, message.passages, this.props.vault.entries) }))
        this.unqueue(id, message.id)
      return
    }
    if (pending?.ai && pending.conversationId === message.conversationId) {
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
    this.drafts(id, { queue: [message, ...this.get(id).drafts.queue] })
    if (!this.get(id).pending) await this.go(id, message.conversationId, true)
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
    const { id: sent, conversationId, ...draft } = message
    const at = queue.indexOf(message)
    if (at < 0) return
    const other = { ...prompt, id: crypto.randomUUID(), conversationId, ...this.around(id) }
    const all = !isBlank(prompt) ? queue.toSpliced(place ?? at, 0, other) : queue
    const rest = all.filter((waits) => waits !== message)
    this.drafts(id, { prompt: draft, queue: rest, place: all.indexOf(message) })
  }
  /** Gives a message back that got no answer: to where it was changed, or to the field. */
  back(id: string, { id: sent, joined = [sent], conversationId, after, was, ...draft }: Prompt) {
    if (was) {
      if (was.text !== draft.text) this.set(id, { editing: { id: was.id, text: draft.text } })
      return
    }
    const { prompt, queue } = this.get(id).drafts
    const rest = queue.filter((message) => !joined.includes(message.id))
    const message = { ...draft, failed: sent }
    // It can go out again only as another one. The field belongs to the open chat.
    if (!isBlank(prompt) || conversationId !== this.get(id).conversationId)
      this.drafts(id, { queue: [{ ...message, id: crypto.randomUUID(), conversationId }, ...rest] })
    else this.drafts(id, { prompt: message, queue: rest, place: 0 })
  }
}
