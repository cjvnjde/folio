import { api } from '../api'
import { getPrivate, putPrivate } from '../sync/storage'
import type { AssistantProps, Document, Message, Range, Thread } from '../types'
import { anchor, applyChange, matches, scope, validate, type Change } from './changes'
import { run } from './run'

interface Prompt {
  text: string
  model?: string
  reasoningEffort?: string
  selection?: Range | null
  contextIds: string[]
}
interface Drafts {
  prompt: Prompt
  inputs: Record<string, { text: string }>
  unsaved?: Thread
}
interface Conversation {
  id: string
  messages: Message[]
}
interface Pending {
  threadId?: string
  user: Message
  controller: AbortController
}
export interface Page {
  drafts: Drafts
  conversations: Conversation[]
  conversationId?: string
  loading?: boolean
  clearing?: boolean
  historyError?: string
  pending?: Pending
  errors: Record<string, string>
  changes: Record<string, Change>
}
const blank: Prompt = { text: '', contextIds: [] }
const initial: Page = {
  drafts: { prompt: blank, inputs: {} },
  conversations: [],
  errors: {},
  changes: {},
}
const message = (text: string, author = 'user'): Message => ({
  text,
  author,
  id: crypto.randomUUID(),
  at: new Date().toISOString(),
})
const chatURL = (id: string) => `/api/files/${encodeURIComponent(id)}/chat`

export function errorMessage(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason)
}

export function unavailable({ session, vault }: AssistantProps) {
  if (vault.expired) return 'Sign in to send to AI.'
  if (!vault.online) return 'Offline. Reconnect to send.'
  if (!session.ai.configured) return 'AI is not configured.'
  return ''
}

// Local drafts can outlive a change to the provider's allowlist.
export function modelSettings({ session: { ai } }: AssistantProps, prompt: Prompt) {
  const { model, reasoningEffort } = prompt
  if (model && !Object.hasOwn(ai.models, model)) return {}
  const levels = ai.models[model || ai.model]
  return {
    model: model !== ai.model ? model : undefined,
    reasoningEffort: reasoningEffort && levels?.includes(reasoningEffort) ? reasoningEffort : undefined,
  }
}

export function conversation(page: Page) {
  return page.conversations.find((c) => c.id === page.conversationId)
}

// The store lives as long as the mounted workspace, not the active note.
// Every late mutation is addressed by immutable note and conversation IDs.
export class Book {
  private pages = new Map<string, Page>()
  private listeners = new Set<() => void>()
  private visit = 0
  private mounted = true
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
      for (const page of this.pages.values()) page.pending?.controller.abort()
    }
  }
  async open(id: string) {
    this.visit++
    if (!id) return
    if (!this.pages.has(id)) {
      this.set(id, { loading: true })
      const { session } = this.props
      if (session.trusted) {
        try {
          const [drafts, conversations] = await Promise.all([
            getPrivate<Drafts>(session, `drafts:${id}`),
            getPrivate<Conversation[]>(session, `chat:${id}`),
          ])
          const page = this.get(id)
          if (drafts && page.drafts === initial.drafts) this.set(id, { drafts })
          if (conversations && page.conversations === initial.conversations) {
            this.set(id, { conversations, conversationId: page.conversationId ?? conversations[0]?.id })
          }
        } catch (error) {
          this.props.onError(errorMessage(error))
        }
      }
      this.set(id, { loading: false })
    }
    await this.refresh(id)
  }
  async refresh(id: string) {
    const { vault } = this.props
    const start = this.get(id)
    if (
      !id ||
      !vault.online ||
      vault.expired ||
      start.loading ||
      start.pending ||
      start.clearing ||
      !vault.doc?.revision
    )
      return
    try {
      const conversations = (await api<Conversation[]>(chatURL(id))) ?? []
      const page = this.get(id)
      if (page.pending || page.clearing || page.conversations !== start.conversations) return
      this.set(id, {
        historyError: '',
        conversations,
        conversationId: page.conversationId ?? conversations[0]?.id,
      })
      this.persist(`chat:${id}`, conversations)
    } catch (error) {
      this.set(id, { historyError: errorMessage(error) })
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
    this.persist(`drafts:${id}`, drafts)
  }
  prompt(id: string, patch: Partial<Prompt>) {
    this.drafts(id, { prompt: { ...this.get(id).drafts.prompt, ...patch } })
  }
  selectChat(id: string, conversationId: string = crypto.randomUUID(), text = '') {
    const { drafts, errors } = this.get(id)
    this.drafts(id, { prompt: { ...blank, text, ...modelSettings(this.props, drafts.prompt) } })
    this.set(id, { conversationId, errors: { ...errors, page: '' } })
  }
  input(id: string, key: string, text: string) {
    this.drafts(id, { inputs: { ...this.get(id).drafts.inputs, [key]: { text } } })
  }
  newThread(doc: Document, range: Range) {
    const { unsaved, inputs } = this.get(doc.id).drafts
    const id = unsaved?.id ?? crypto.randomUUID()
    const thread: Thread = {
      ...anchor(doc, range),
      id,
      updatedAt: new Date().toISOString(),
      messages: [],
      status: 'open',
    }
    this.drafts(doc.id, {
      unsaved: thread,
      inputs: { ...inputs, [id]: { text: inputs[id]?.text ?? '' } },
    })
    return id
  }
  discard(id: string, key: string) {
    const { unsaved, inputs } = this.get(id).drafts
    const { [key]: removed, ...rest } = inputs
    this.drafts(id, { inputs: rest, unsaved: key === unsaved?.id ? undefined : unsaved })
  }
  async clear(id: string) {
    if (this.get(id).pending || this.get(id).clearing) return
    this.set(id, { clearing: true })
    try {
      await api(chatURL(id), { method: 'DELETE' })
      const { changes, conversations } = this.get(id)
      const kept = { ...changes }
      for (const chat of conversations) delete kept[chat.id]
      this.set(id, {
        conversations: [],
        changes: kept,
        historyError: '',
      })
      this.selectChat(id)
      this.persist(`chat:${id}`, undefined)
    } catch (error) {
      this.props.onError(errorMessage(error))
    } finally {
      this.set(id, { clearing: false })
    }
  }
  change(id: string, key: string, value?: Change) {
    const changes = { ...this.get(id).changes }
    if (value) changes[key] = value
    else delete changes[key]
    this.set(id, { changes })
  }
  apply(id: string, key: string) {
    const value = this.get(id).changes[key]
    if (!value || (value.state !== 'applied' && value.state !== 'restoration')) return
    this.change(id, key, applyChange(this.props, id, value))
  }
  private error(id: string, key: string, text: string) {
    this.set(id, { errors: { ...this.get(id).errors, [key]: text } })
  }
  async submit(doc: Document, selection?: Range | null, thread?: Thread) {
    const { id } = doc
    const page = this.get(id)
    const { editor, vault } = this.props
    if (!editor.current || vault.doc?.id !== id || page.pending || page.clearing) return
    const { prompt, inputs } = page.drafts
    const question = thread ? inputs[thread.id]?.text : prompt.text
    const ai = !unavailable(this.props)
    if (!question?.trim() || (!thread && !ai)) return
    const key = thread?.id ?? page.conversationId ?? crypto.randomUUID()
    const lane = thread?.id ?? 'page'
    const text = editor.current.getText()
    const target = thread ?? selection
    const settings = modelSettings(this.props, prompt)
    const contextIds = thread ? [] : prompt.contextIds
    if ((target && !matches(text, target)) || (thread && thread.status !== 'open')) {
      this.error(id, lane, 'The passage changed. Select it again before sending.')
      return
    }
    if (ai && new TextEncoder().encode(question).length > 8192) {
      this.error(id, lane, 'Shorten your message to 8,192 UTF-8 bytes or less.')
      return
    }
    const visit = this.visit
    const controller = new AbortController()
    const { signal } = controller
    const user = message(question)
    const pending = { threadId: thread?.id, user, controller }
    this.set(id, { pending, conversationId: thread ? page.conversationId : key })
    this.error(id, lane, '')
    try {
      if (thread) {
        await vault.thread({ ...thread, messages: [...thread.messages, user], updatedAt: user.at })
        this.discard(id, thread.id)
      }
      if (!ai) return
      signal.throwIfAborted()
      if (thread || contextIds.length || !doc.revision) {
        await vault.flush()
        await vault.sync()
      }
      signal.throwIfAborted()
      const baseRevision = doc.revision || (await this.props.vault.read(id)).revision
      if (!baseRevision) throw new Error('Sync this note before sending to AI.')
      const result = await run(
        {
          documentId: id,
          baseRevision,
          text,
          ...settings,
          prompt: question,
          selection: target ? scope(target) : undefined,
          contextIds,
          conversationId: thread ? undefined : key,
          threadId: thread?.id,
        },
        signal,
      )
      signal.throwIfAborted()
      const answer = message(result.reply ?? '', 'ai')
      if (thread) {
        const current = this.props.vault
        const latest = current.doc?.id === id ? current.doc : await current.read(id)
        signal.throwIfAborted()
        const live = latest.threads?.find((t) => t.id === thread.id)
        if (!live) throw new Error('The original thread is unavailable.')
        await this.props.vault.thread({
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
        if (this.get(id).drafts.prompt === prompt) this.drafts(id, { prompt: { ...blank, ...settings } })
      }
      signal.throwIfAborted()
      if (result.edits?.length) {
        const patches = validate(text, result.edits, target ?? undefined)
        if (!patches.length) return
        const change: Change = {
          base: text,
          patches,
          prompt: question,
          contextIds,
          state: 'stale',
          threadId: thread?.id,
          selection: target ? scope(target) : undefined,
        }
        this.change(id, key, visit === this.visit ? applyChange(this.props, id, change) : change)
      }
    } catch (error) {
      this.error(id, lane, signal.aborted && error === signal.reason ? 'Stopped.' : errorMessage(error))
    } finally {
      this.set(id, { pending: undefined })
    }
  }
}
