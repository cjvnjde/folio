import type { EditorState } from '@codemirror/state'
import {
  compactChat,
  getConversations,
  type ChatMessage,
  type Compacted,
  type Conversation,
  type Document,
  type Thread,
} from '../api'
import { iconFile } from '../icons/pageIcons'
import { errorMessage } from '../lib/errors'
import { anchor, type SourceRange } from '../markdown/passages'
import type { Change } from './changes'
import { sameRange } from './context'
import { followText, joinDrafts, readDrafts, type Drafts, type PromptDraft } from './drafts'
import { modelSettings } from './models'
import { canCompact, emptyPage, type PageState } from './pageState'
import { readPrivate, writePrivate, type PagePrivates } from './pageStorage'
import { submit, type Extras } from './submit'
import type { NotePrivate } from '../sync/storage'
import type { AssistantProps } from './types'

/**
 * The state of the assistant for every note: unsent text, chats, the message
 * on its way. It lives as long as the mounted workspace, not the active note,
 * so every late change is addressed by the IDs of its note and conversation.
 */
export class Book {
  /** The cursor and undo history of each unsent prompt while its field is not on the page. */
  readonly promptStates = new Map<string, EditorState>()
  private pages = new Map<string, PageState>()
  private listeners = new Set<() => void>()
  // The text each page's drafts refer to.
  private texts = new Map<string, string>()
  private shown = ''
  private visit = 0
  private mounted = true
  private history?: AbortController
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
    this.pages.set(id, { ...this.get(id), ...delta })
    for (const listener of this.listeners) listener()
  }
  connect() {
    this.mounted = true
    return () => {
      this.mounted = false
      this.stop()
    }
  }
  /** Ends everything that involves the assistant. A comment is still saved. */
  stop() {
    this.history?.abort()
    this.history = undefined
    for (const { pending } of this.pages.values()) {
      if (pending?.ai) pending.controller.abort()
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
  /** Gives the workspace until the page that is open now is left. */
  visiting(id: string) {
    const { visit } = this
    return () => (visit === this.visit && this.props.vault.doc?.id === id ? this.props : undefined)
  }
  private async load(id: string): Promise<void> {
    if (!id || this.get(id).loading) return
    const { draftsLoaded, historyLoaded } = this.get(id)
    const history = this.props.preferences.enabled && !historyLoaded
    if (!draftsLoaded || history) {
      this.set(id, { loading: true })
      const { session } = this.props
      if (session.trusted) {
        try {
          const [stored, conversations, icons] = await Promise.all([
            draftsLoaded ? undefined : readPrivate(session, 'drafts', id),
            history ? readPrivate(session, 'chat', id) : undefined,
            history ? readPrivate(session, 'chat-icons', id) : undefined,
          ])
          const page = this.get(id)
          if (icons && page.icons === emptyPage.icons) this.set(id, { icons })
          if (stored) this.set(id, { drafts: joinDrafts(readDrafts(stored), page.drafts) })
          if (page.drafts !== emptyPage.drafts) this.persist('drafts', id, this.get(id).drafts)
          if (conversations && page.conversations === emptyPage.conversations) this.show(id, conversations)
        } catch (error) {
          this.props.onError(errorMessage(error))
        }
      }
      this.set(id, { loading: false, draftsLoaded: true, historyLoaded: history })
      // AI may have been enabled while the comment drafts were loading.
      if (!history && this.props.preferences.enabled) return this.load(id)
    }
    if (this.props.preferences.enabled) await this.refresh(id)
  }
  /** Gets the page's chats from the server. */
  async refresh(id: string) {
    if (!this.mounted || !this.props.preferences.enabled) return
    const { vault } = this.props
    const start = this.get(id)
    if (!id || vault.doc?.id !== id || !vault.doc.revision || vault.restoring) return
    if (!vault.online || vault.expired || start.loading || start.pending) return
    this.history ??= new AbortController()
    const { signal } = this.history
    try {
      const conversations = (await getConversations(id, signal)) ?? []
      const page = this.get(id)
      if (signal.aborted || page.pending || page.conversations !== start.conversations) return
      this.set(id, { historyError: '' })
      this.show(id, conversations)
      this.persist('chat', id, conversations)
    } catch (error) {
      if (!signal.aborted) this.set(id, { historyError: errorMessage(error) })
    }
  }
  private show(id: string, conversations: Conversation[]) {
    const { conversationId = conversations[0]?.id } = this.get(id)
    this.set(id, { conversations, conversationId })
  }
  private persist<Name extends NotePrivate>(name: Name, id: string, value: PagePrivates[Name]) {
    const { session, onError } = this.props
    if (this.mounted && session.trusted) {
      void writePrivate(session, name, id, value).catch((error) =>
        onError(`Could not save assistant data locally: ${error.message}`),
      )
    }
  }

  private drafts(id: string, delta: Partial<Drafts>) {
    const drafts = { ...this.get(id).drafts, ...delta }
    this.set(id, { drafts })
    // Until the stored drafts are read, this would replace them.
    if (this.get(id).draftsLoaded) this.persist('drafts', id, drafts)
  }
  /** Tells the drafts of a page about its text, whenever that changed. */
  follow({ id, text }: Document) {
    const before = this.texts.get(id)
    if (before === text) return
    this.texts.set(id, text)
    const { drafts } = this.get(id)
    const moved = before === undefined ? drafts : followText(drafts, before, text)
    if (moved !== drafts) this.drafts(id, moved)
  }
  prompt(id: string, patch: Partial<PromptDraft>) {
    this.drafts(id, { prompt: { ...this.get(id).drafts.prompt, ...patch } })
  }
  /** Keeps an unsent comment or reply. */
  input(id: string, threadId: string, text: string) {
    this.drafts(id, { inputs: { ...this.get(id).drafts.inputs, [threadId]: { text } } })
  }
  /** Starts a comment on a passage, or moves the unsent one there. Gives its ID. */
  newThread(doc: Document, range: SourceRange, moving?: string) {
    const { comments } = this.get(doc.id).drafts
    const index = comments.findIndex((t) => (moving ? t.id === moving : sameRange(t, range)))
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
    this.set(id, { conversationId })
    this.setError(id, 'page', '')
  }
  /** Adds an answered prompt to its chat, which becomes the first one, and empties the prompt field. */
  addTurn(id: string, conversationId: string, question: ChatMessage, answer: ChatMessage) {
    const { conversations, drafts } = this.get(id)
    const previous = conversations.find((c) => c.id === conversationId)?.messages ?? []
    const next = [
      { id: conversationId, messages: [...previous, question, answer] },
      ...conversations.filter((c) => c.id !== conversationId),
    ]
    this.set(id, { conversations: next })
    this.persist('chat', id, next)
    const { text, model, reasoningEffort } = drafts.prompt
    // The next prompt keeps only explicit choices, so that a chat follows
    // changes to the workspace's defaults.
    if (text === question.text) this.drafts(id, { prompt: { text: '', model, reasoningEffort } })
  }
  /** Lets the assistant go on from a summary of the open chat. */
  async compact(id: string) {
    const page = this.get(id)
    const { conversationId } = page
    if (!conversationId || page.pending || !canCompact(page)) return
    const controller = new AbortController()
    const { signal } = controller
    this.set(id, { pending: { ai: true, controller, progress: 'Summarizing the chat…' } })
    this.setError(id, 'page', '')
    try {
      const { model } = modelSettings(this.props, page.drafts.prompt)
      this.compacted(id, conversationId, await compactChat(id, conversationId, model, signal))
      this.setChange(id, conversationId)
    } catch (error) {
      if (this.props.preferences.enabled)
        this.setError(id, 'page', signal.aborted ? 'Stopped.' : errorMessage(error))
    } finally {
      this.set(id, { pending: undefined })
    }
  }
  /** Keeps a new summary with the last message that it stands for. */
  compacted(id: string, conversationId: string | undefined, { messageId, summary }: Compacted) {
    const conversations = this.get(id).conversations.map((chat) =>
      chat.id === conversationId
        ? { ...chat, messages: chat.messages.map((m) => (m.id === messageId ? { ...m, summary } : m)) }
        : chat,
    )
    this.set(id, { conversations })
    this.persist('chat', id, conversations)
  }
  async chatIcon(id: string, value: string | File) {
    const page = this.get(id)
    const key = page.conversationId ?? crypto.randomUUID()
    if (!page.conversationId) this.set(id, { conversationId: key })
    try {
      const icon =
        typeof value === 'string' ? value : await iconFile(value, key, this.props.session.uploadLimit)
      const icons = { ...this.get(id).icons }
      if (icon) icons[key] = icon
      else delete icons[key]
      this.set(id, { icons })
      this.persist('chat-icons', id, icons)
    } catch (error) {
      this.props.onError(errorMessage(error))
    }
  }

  /** What went wrong in a thread, or for "page" in the chat. Empty when nothing did. */
  setError(id: string, key: string, text: string) {
    this.set(id, { errors: { ...this.get(id).errors, [key]: text } })
  }
  /** What the last answer of a thread or a conversation did to the note. */
  setChange(id: string, key: string, value?: Change) {
    const { [key]: removed, ...changes } = this.get(id).changes
    if (value) changes[key] = value
    this.set(id, { changes })
  }
  submit(doc: Document, thread?: Thread, extras?: Extras) {
    return submit(this, doc, thread, extras)
  }
}
