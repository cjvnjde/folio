import { getConversations, reportOutcome } from '../api'
import { iconFile } from '../icons/pageIcons'
import { getPrivate, putPrivate } from '../sync/storage'
import type { ChatMessage, Conversation, Document, EditOutcome, Entry, RunEvent, Thread } from '../api'
import type { SourceRange } from '../markdown/passages'
import type { AssistantProps, ChatAttachments } from './types'
import {
  followText,
  joinDrafts,
  readDrafts,
  type Drafts,
  type PromptDraft,
  type StoredDrafts,
} from './drafts'
import { applyChange, validate, within, type Edit, type Change } from './changes'
import { anchor, matches, scope } from '../markdown/passages'
import { commentOnImage } from './images'
import { passageMentions } from './context'
import { run } from './run'
import { prepareWorkspace } from './workspace'
import { abortable } from './abortable'
import { errorMessage } from '../lib/errors'

interface Pending {
  stream?: string
  progress?: string
  ai: boolean
  threadId?: string
  image?: boolean
  user: ChatMessage
  controller: AbortController
}
export interface Page {
  drafts: Drafts
  conversations: Conversation[]
  conversationId?: string
  icons: Record<string, string | File>
  loading?: boolean
  draftsLoaded?: boolean
  historyLoaded?: boolean
  historyError?: string
  pending?: Pending
  errors: Record<string, string>
  changes: Record<string, Change>
}
const initial: Page = {
  drafts: { prompt: { text: '' }, inputs: {}, comments: [] },
  conversations: [],
  icons: {},
  errors: {},
  changes: {},
}
const message = (id: string, author: 'user' | 'ai', text: string): ChatMessage => ({
  id,
  author,
  text,
  at: new Date().toISOString(),
})

export function unavailable({ preferences, session, vault }: AssistantProps) {
  if (!preferences.enabled) return 'AI is turned off.'
  if (vault.expired) return 'Sign in to send to AI.'
  if (!vault.online) return 'Offline. Reconnect to send.'
  if (!session.ai.configured) return 'AI is not configured.'
  if (!session.ai.model) return 'Enable a chat model in Settings.'
  return ''
}

// Saved prompt overrides can outlive the models and levels enabled in Settings.
export function modelSettings({ session: { ai } }: AssistantProps, prompt: PromptDraft) {
  const allowed = !!prompt.model && Object.hasOwn(ai.models, prompt.model)
  const model = allowed ? prompt.model! : ai.model
  const levels = ai.models[model]
  const effort = !prompt.model || allowed ? prompt.reasoningEffort : undefined
  return {
    model: model !== ai.model ? model : undefined,
    reasoningEffort: effort && levels?.includes(effort) ? effort : undefined,
  }
}

// Keep only explicit overrides so existing chats follow changes to workspace defaults.
function resetPrompt({ model, reasoningEffort }: PromptDraft): PromptDraft {
  return { text: '', model, reasoningEffort }
}

export function conversation(page: Page) {
  return page.conversations.find((c) => c.id === page.conversationId)
}

// The store lives as long as the mounted workspace, not the active note.
// Every late mutation is addressed by immutable note and conversation IDs.
export class Book {
  private pages = new Map<string, Page>()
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
    return this.pages.get(id) ?? initial
  }
  set(id: string, delta: Partial<Page>) {
    if (!this.mounted) return
    const page = { ...this.get(id), ...delta }
    this.pages.set(id, page)
    for (const listener of this.listeners) listener()
  }
  connect() {
    this.mounted = true
    return () => {
      this.mounted = false
      this.stop()
    }
  }
  stop() {
    this.history?.abort()
    this.history = undefined
    for (const { pending } of this.pages.values()) {
      if (pending?.ai) pending.controller.abort()
    }
  }
  // Also called for the page on screen, when its server or AI becomes available.
  // Only another page ends the visit that lets a run change this one.
  open(id: string) {
    if (id !== this.shown) this.visit++
    this.shown = id
    return this.load(id)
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
            draftsLoaded ? undefined : getPrivate<StoredDrafts>(session, `drafts:${id}`),
            history && getPrivate<Conversation[]>(session, `chat:${id}`),
            history && getPrivate<Page['icons']>(session, `chat-icons:${id}`),
          ])
          const page = this.get(id)
          if (icons && page.icons === initial.icons) this.set(id, { icons })
          if (stored) this.set(id, { drafts: joinDrafts(readDrafts(stored), page.drafts) })
          if (page.drafts !== initial.drafts) this.persist(`drafts:${id}`, this.get(id).drafts)
          if (conversations && page.conversations === initial.conversations) {
            this.set(id, { conversations, conversationId: page.conversationId ?? conversations[0]?.id })
          }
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
  /** Tells the drafts of a page about its text, whenever that changed. */
  follow({ id, text }: Document) {
    const before = this.texts.get(id)
    if (before === text) return
    this.texts.set(id, text)
    const { drafts } = this.get(id)
    const moved = before === undefined ? drafts : followText(drafts, before, text)
    if (moved !== drafts) this.drafts(id, moved)
  }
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
      this.set(id, {
        historyError: '',
        conversations,
        conversationId: page.conversationId ?? conversations[0]?.id,
      })
      this.persist(`chat:${id}`, conversations)
    } catch (error) {
      if (!signal.aborted) this.set(id, { historyError: errorMessage(error) })
    }
  }
  private persist(key: string, data: unknown) {
    const { session, onError } = this.props
    if (this.mounted && session.trusted) {
      void putPrivate(session, key, data).catch((error) =>
        onError(`Could not save assistant data locally: ${error.message}`),
      )
    }
  }
  private drafts(id: string, delta: Partial<Drafts>) {
    const drafts = { ...this.get(id).drafts, ...delta }
    this.set(id, { drafts })
    // Until the stored drafts are read, this would replace them.
    if (this.get(id).draftsLoaded) this.persist(`drafts:${id}`, drafts)
  }
  prompt(id: string, patch: Partial<PromptDraft>) {
    this.drafts(id, { prompt: { ...this.get(id).drafts.prompt, ...patch } })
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
      this.persist(`chat-icons:${id}`, icons)
    } catch (error) {
      this.props.onError(errorMessage(error))
    }
  }
  // The unsent prompt belongs to the page and stays for the chat that is opened.
  selectChat(id: string, conversationId: string = crypto.randomUUID()) {
    this.set(id, { conversationId, errors: { ...this.get(id).errors, page: '' } })
  }
  input(id: string, key: string, text: string) {
    this.drafts(id, { inputs: { ...this.get(id).drafts.inputs, [key]: { text } } })
  }
  newThread(doc: Document, range: SourceRange, moving?: string) {
    const { comments } = this.get(doc.id).drafts
    const index = comments.findIndex((t) =>
      moving ? t.id === moving : t.from === range.from && t.quote === range.quote,
    )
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
  discard(id: string, key: string) {
    const { comments, inputs } = this.get(id).drafts
    const { [key]: removed, ...rest } = inputs
    const index = comments.findIndex((t) => t.id === key)
    this.drafts(id, { inputs: rest, comments: index < 0 ? comments : comments.toSpliced(index, 1) })
  }
  change(id: string, key: string, value?: Change) {
    const changes = { ...this.get(id).changes }
    if (value) changes[key] = value
    else delete changes[key]
    this.set(id, { changes })
  }
  private error(id: string, key: string, text: string) {
    this.set(id, { errors: { ...this.get(id).errors, [key]: text } })
  }
  async submit(
    doc: Document,
    thread?: Thread,
    {
      autoIds = [],
      contextIds = [],
      linkIds = [],
      image,
      commentOnly,
    }: ChatAttachments & { image?: Entry; commentOnly?: boolean } = {},
  ) {
    const { id } = doc
    const page = this.get(id)
    const { editor, vault } = this.props
    if (!editor.current || vault.doc?.id !== id || page.pending) return
    const { prompt, inputs } = page.drafts
    const question = thread ? inputs[thread.id]?.text : prompt.text
    const ai = !commentOnly && !unavailable(this.props)
    if (!question?.trim() || (!thread && !ai)) return
    const key = thread?.id ?? page.conversationId ?? crypto.randomUUID()
    const lane = thread?.id ?? 'page'
    const text = editor.current.getText()
    const references = thread ? [] : passageMentions(question, prompt.passages)
    const passages = references.length ? [...new Set(references.map((r) => r.passage))] : undefined
    const limits = thread ?? passages
    if (
      passages?.some((p) => !matches(text, p)) ||
      (thread && (!matches(text, thread) || thread.status !== 'open'))
    ) {
      this.error(id, lane, 'The passage changed. Select it again before sending.')
      return
    }
    const visit = this.visit
    const controller = new AbortController()
    const { signal } = controller
    const requestId = crypto.randomUUID()
    // The server gives the messages of a chat the same IDs (internal/ai/history.go),
    // so its copy of the history replaces this one unseen.
    const user = { ...message(`${requestId}-user`, 'user', question), passages }
    const pending = { ai, threadId: thread?.id, user, controller }
    this.set(id, { pending, conversationId: thread ? page.conversationId : key })
    this.error(id, lane, '')
    this.change(id, key)
    try {
      if (thread) {
        await vault.thread({ ...thread, messages: [...thread.messages, user], updatedAt: user.at })
        this.discard(id, thread.id)
      }
      if (!ai) return
      signal.throwIfAborted()
      if (thread || autoIds.length || contextIds.length || linkIds.length || !doc.revision) {
        await abortable(vault.flush(), signal)
        await abortable(vault.sync(), signal)
      }
      signal.throwIfAborted()
      const baseRevision = doc.revision || (await abortable(vault.read(id), signal)).revision
      if (!baseRevision) throw new Error('Sync this note before sending to AI.')
      const result: RunEvent =
        image && thread
          ? await commentOnImage(
              () => (visit === this.visit ? this.props : undefined),
              thread,
              image,
              question,
              signal,
              () => this.set(id, { pending: { ...pending, image: true } }),
            )
          : await run(
              {
                requestId,
                documentId: id,
                baseRevision,
                text,
                ...modelSettings(this.props, prompt),
                prompt: question,
                theme: this.props.dark ? 'dark' : 'light',
                passages,
                selection: thread ? scope(thread) : undefined,
                autoIds,
                contextIds,
                linkIds,
                conversationId: thread ? undefined : key,
                threadId: thread?.id,
              },
              signal,
              (update) => this.set(id, { pending: { ...pending, ...update } }),
            )
      signal.throwIfAborted()
      let reply = result.reply ?? ''
      let applied = false
      if (result.edits?.length || result.actions?.length) {
        this.set(id, { pending: { ...pending, progress: 'Applying changes…' } })
        let outcome: EditOutcome = 'skipped'
        try {
          const steps = result.actions?.length
            ? await prepareWorkspace(() => this.props, result.actions, signal)
            : []
          if (visit !== this.visit || this.props.vault.doc?.id !== id)
            throw new Error('The original page is no longer open.')
          const edits: Edit[] = result.edits ?? []
          const layout = edits.some((e) => e.layout)
          if (layout) {
            const sizes = edits.map(({ from, to, expected: quote, layout }) => {
              if (!layout || !quote || !matches(text, { from, to, quote }) || !within(from, to, limits))
                throw new Error('The layout request does not match the selected block.')
              return { from, to, quote, layout }
            })
            if (
              (thread &&
                !this.props.vault.doc.threads.some(
                  (t) =>
                    t.id === thread.id &&
                    t.status === 'open' &&
                    t.from === thread.from &&
                    t.quote === thread.quote,
                )) ||
              !editor.current?.applyLayout(text, sizes)
            )
              throw new Error('Could not resize this block. Check the selection and try again.')
            applied = true
            this.change(id, key, { applied, prompt: question, passages })
          } else if (result.edits?.length) {
            const patches = validate(text, result.edits, limits)
            if (!patches.length) throw new Error('Empty edit.')
            const current = this.props.vault
            const applicable =
              !image ||
              (current.doc?.path === doc.path &&
                current.entries.some(
                  (entry) =>
                    !entry.deleted &&
                    entry.id === image.id &&
                    entry.hash === image.hash &&
                    entry.path === image.path,
                ))
            applied = applicable && applyChange(this.props, id, text, patches, thread)
            this.change(id, key, {
              applied,
              prompt: question,
              passages,
              edits: applied ? patches.map(({ quote, replacement }) => ({ quote, replacement })) : undefined,
            })
          }

          if (!edits.length || applied) {
            for (const step of steps) {
              signal.throwIfAborted()
              await step()
              applied = true
            }
          }
          if (applied) outcome = 'applied'
        } catch (error) {
          outcome = applied ? 'partial' : 'skipped'
          this.error(id, lane, signal.aborted ? 'Stopped.' : errorMessage(error))
        }
        if (outcome === 'skipped') reply = 'Changes skipped. Nothing was applied.'
        if (outcome === 'partial') reply = 'Some changes were applied. Check the affected notes.'
        if (!thread) {
          try {
            await reportOutcome(requestId, outcome, AbortSignal.timeout(5000))
          } catch {
            this.error(id, lane, 'Could not confirm the change status in chat history.')
          }
        }
      }
      const answer = message(`${requestId}-ai`, 'ai', reply)
      if (thread) {
        // An edit moves the thread to its new text. Wait until that is saved
        // and read the store, since the rendered copy can still be behind.
        const { vault } = this.props
        await vault.flush()
        const latest = await vault.read(id)
        // The thread has to tell about an edit that is already in the note.
        if (!applied) signal.throwIfAborted()
        const live = latest.threads?.find((t) => t.id === thread.id)
        if (!live) throw new Error('The original thread is unavailable.')
        await vault.thread({
          ...live,
          messages: [...live.messages, answer],
          updatedAt: answer.at,
        })
      } else {
        const list = this.get(id).conversations
        const previous = list.find((c) => c.id === key)?.messages ?? []
        const conversations = [
          { id: key, messages: [...previous, user, answer] },
          ...list.filter((c) => c.id !== key),
        ]
        this.set(id, { conversations })
        this.persist(`chat:${id}`, conversations)
        if (this.get(id).drafts.prompt.text === question) this.drafts(id, { prompt: resetPrompt(prompt) })
      }
    } catch (error) {
      if (!signal.aborted || this.props.preferences.enabled)
        this.error(id, lane, signal.aborted && error === signal.reason ? 'Stopped.' : errorMessage(error))
    } finally {
      this.set(id, { pending: undefined })
    }
  }
}
