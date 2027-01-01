import dayjs from 'dayjs'
import { dropNext, keepNext, statusOf, type NextMessage } from '../../api'
import type { Book } from './book'
import { contextFiles, fits, sharedBy } from '../message/context'
import { joinWaiting, type Waiting } from '../message/drafts'
import { modelSettings } from '../state/models'
import { chatOf } from '../state/ownChat'
import { answerId, waiting } from '../state/pageState'
import type { AssistantProps } from '../state/types'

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
  // By run, what the server keeps for after it, as far as this page knows.
  private told = new Map<string, { page: string; message: string; first?: string }>()
  // Pages where messages waited before they were closed, so the server can have a copy.
  private cameBack = new Set<string>()
  private telling = new Set<string>()
  constructor(private book: Book) {}

  /** Messages waited here before the page was closed. */
  came(id: string) {
    this.cameBack.add(id)
  }

  /** Tells the server what waits now, unless it knows. */
  async update(id: string) {
    if (this.telling.has(id)) return // It looks once more when it is done.
    this.telling.add(id)
    for (;;) {
      const change = this.change(id)
      if (!change) break
      const { run, request, message } = change
      try {
        await (request ? keepNext(run, { ...request, now: dayjs().format() }) : dropNext(run))
      } catch (error) {
        if (!statusOf(error)) {
          await new Promise((resolve) => setTimeout(resolve, patience))
          continue
        }
        // The answer is there already, and this page sends the message itself.
      }
      this.told.set(run, { page: id, message, first: request?.requestId })
    }
    this.telling.delete(id)
  }

  private change(id: string): { run: string; request?: NextMessage; message: string } | undefined {
    if (!this.book.isMounted) return
    const page = this.book.get(id)
    const runs = new Set<string>()
    for (const pending of page.running) {
      const { conversationId: chat, started, user } = pending
      if (!chat) continue
      const run = user.id.replace(/-user$/, '')
      runs.add(run)
      if (!started) continue
      const list = waiting(page, chat, answerId(pending)).filter(({ held }) => !held)
      const request = list.length ? this.request(id, run, list) : undefined
      const message = request ? JSON.stringify(request) : ''
      const known = this.told.get(run)?.message ?? (this.cameBack.has(id) ? 'unknown' : '')
      if (message !== known) return { run, request, message }
    }
    for (const [run, { page: where, message, first }] of this.told) {
      if (where !== id || runs.has(run)) continue
      // Something went wrong, and the owner looks at it first. Or nothing waits any more.
      const waits = page.drafts.queue.some((one) => one.id === first && !one.held)
      const isSent = page.running.some(({ user }) => user.id === `${first}-user`)
      if (message && !waits && !isSent) return { run, message: '' }
      if (!waits) this.told.delete(run)
    }
  }

  private request(id: string, run: string, list: Waiting[]): NextMessage {
    const { props } = this.book
    const { vault, session, dark } = props
    const { message, joined } = together(props, id, list)
    return {
      requestId: message.id,
      joined,
      documentId: chatOf(id) ? undefined : id,
      pageId: message.page,
      conversationId: message.conversationId,
      ...modelSettings(props, message),
      prompt: message.text,
      theme: dark ? 'dark' : 'light',
      passages: message.passages?.length ? message.passages : undefined,
      open: message.open,
      // Another version of the chat can have a newer answer by then.
      after: run,
      ...sharedBy(message.text, contextFiles(vault.entries, message.page ?? id, session.ai.servers)),
    }
  }
}
