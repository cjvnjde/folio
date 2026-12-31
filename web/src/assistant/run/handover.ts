import dayjs from 'dayjs'
import { dropNext, keepNext, statusOf, type NextMessage } from '../../api'
import type { Book } from './book'
import { contextFiles, fits, sharedBy } from '../message/context'
import { joinWaiting, type Waiting } from '../message/drafts'
import { modelSettings } from '../state/models'
import { chatOf } from '../state/ownChat'
import { chatEnd, following, type PageState } from '../state/pageState'
import type { AssistantProps } from '../state/types'
import { shownChat } from '../state/versions'

// How long to wait before the server is told again after a lost connection.
const patience = 5000

/**
 * Makes one message of the first that wait, as many as one can have files and parts for. One
 * message is about one note.
 */
export function together({ vault, session }: AssistantProps, id: string, [message, ...others]: Waiting[]) {
  const index = contextFiles(others.length ? vault.entries : [], message.page ?? id, session.ai.servers)
  const joined = [message.id]
  for (const other of others) {
    const both = joinWaiting(message, other)
    if (other.page !== message.page || !fits(both, index)) break
    joined.push(other.id)
    message = both
  }
  return { message, joined }
}

/**
 * Keeps a copy of the messages that wait on the server. It sends them when no page is
 * there to do it once the answer before them has come.
 */
export class Handover {
  // By page, the last run that the server was told about with its chat, and what it keeps for it.
  private told = new Map<string, { run?: string; chat?: string; message: string }>()
  private telling = new Set<string>()
  constructor(private book: Book) {}

  /** Messages waited here before the page was closed, so the server can have a copy. */
  came(id: string) {
    this.told.set(id, { message: 'unknown' })
  }

  /** Tells the server what waits now, unless it knows. */
  async update(id: string) {
    if (this.telling.has(id)) return // It looks once more when it is done.
    this.telling.add(id)
    for (;;) {
      const change = this.change(id)
      if (!change) break
      const { run, chat, request, message } = change
      try {
        await (request ? keepNext(run, { ...request, now: dayjs().format() }) : dropNext(run))
      } catch (error) {
        if (!statusOf(error)) {
          await new Promise((resolve) => setTimeout(resolve, patience))
          continue
        }
        // The answer is there already, and this page sends the message itself.
      }
      this.told.set(id, { run, chat, message })
    }
    this.telling.delete(id)
  }

  private change(
    id: string,
  ): { run: string; chat?: string; request?: NextMessage; message: string } | undefined {
    if (!this.book.isMounted) return
    const page = this.book.get(id)
    const { pending, paused } = page
    const told = this.told.get(id)
    const chat = pending ? pending.conversationId : told?.chat
    const list = following(page, chat)
    if (!pending) {
      // Something went wrong, and the owner looks at it first. Or nothing waits any more.
      const over = told?.run && told.message && (paused || !list.length)
      return over ? { run: told.run!, message: '' } : undefined
    }
    if (!pending.started) return
    const run = pending.user.id.replace(/-user$/, '')
    // Nothing waits for a new run yet.
    if (told?.run !== run && told?.run) this.told.delete(id)
    // Those that wait stay where they are after a comment, if an answer failed before.
    const request = list.length && !(pending.threadId && paused) ? this.request(id, page, list) : undefined
    const message = request ? JSON.stringify(request) : ''
    if (message === (this.told.get(id)?.message ?? '')) return
    return { run, chat, request, message }
  }

  private request(id: string, page: PageState, list: Waiting[]): NextMessage {
    const { props } = this.book
    const { vault, session, dark } = props
    const { message, joined } = together(props, id, list)
    const { conversationId } = message
    const chat = page.conversations.find(({ id }) => id === conversationId)
    // An answer somewhere else changes nothing in this chat, which can show an older version.
    const elsewhere = page.pending?.conversationId !== conversationId
    const end = elsewhere && chat && (shownChat(chat, chatEnd(page, chat.id)).messages.at(-1)?.id ?? '')
    const after = !end || end === chat?.messages.at(-1)?.id ? undefined : end
    return {
      requestId: message.id,
      joined,
      documentId: chatOf(id) ? undefined : id,
      pageId: message.page,
      conversationId,
      ...modelSettings(props, message),
      prompt: message.text,
      theme: dark ? 'dark' : 'light',
      passages: message.passages?.length ? message.passages : undefined,
      open: message.open,
      after: after?.replace(/-ai$/, ''),
      ...sharedBy(message.text, contextFiles(vault.entries, message.page ?? id, session.ai.servers)),
    }
  }
}
