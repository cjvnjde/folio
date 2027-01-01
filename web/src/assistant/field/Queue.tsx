import { useState, type RefObject } from 'react'
import { ArrowUp, CornerDownRight, Pencil, X } from 'lucide-react'
import { withChatNames } from '../../chats/links'
import { contextFiles, sharedBy } from '../message/context'
import type { Waiting } from '../message/drafts'
import { focusWithoutKeyboard } from './focusWithoutKeyboard'
import { waiting, type PageState } from '../state/pageState'
import { withoutEscapes } from '../../lib/text'
import { withNames } from '../message/parts'
import type { AssistantProps, Surface } from '../state/types'

/** Why a message can't go into the work that is under way, or nothing if it can. */
function held(message: Waiting, { pending }: PageState, { session, vault }: AssistantProps) {
  if (!pending) return
  if (!pending.ai || pending.threadId) return 'It waits for the comment'
  if (pending.conversationId !== message.conversationId) return 'It waits for the answer in another chat'
  // The assistant only gets to change what the message pointed to when it was sent.
  if (pending.user.passages?.some(({ file }) => !file) || message.passages?.length)
    return 'It waits for the answer because of what it points at'
  if (message.page !== pending.page) return 'It waits for the answer because it is about another note'
  if (message.open && message.open.id !== pending.open)
    return 'It waits for the answer because another file is open'
  // The server loads the servers and skills of the first message, and only hears the words of this one.
  const index = contextFiles(vault.entries, '', session.ai.servers)
  const [has, wants] = [pending.user.text, message.text].map((text) => sharedBy(text, index))
  const skill = wants.skills.find((name) => !has.skills.includes(name))
  const lacks = wants.servers.find((name) => !has.servers.includes(name)) ?? (skill && `/${skill}`)
  return lacks && `It waits for the answer because of ${lacks}`
}

/** The messages that wait for the answer before them. */
export function Queue({
  book,
  page,
  doc,
  options,
  input,
}: Surface & { input: RefObject<HTMLElement | null> }) {
  const [sending, setSending] = useState<string>()
  const { id } = doc
  const back = () => focusWithoutKeyboard(input.current)
  const list = waiting(page)
  if (!list.length) return null
  return (
    <ul className="ai-queue" aria-label="Messages that wait">
      {list.map((message) => {
        const why = held(message, page, options)
        const text = withoutEscapes(withChatNames(withNames(message.text)))
        return (
          <li key={message.id}>
            <CornerDownRight size={14} />
            <span dir="auto" title={text}>
              {text}
            </span>
            <button
              aria-label="Send now"
              title={why ?? 'Send now'}
              disabled={!!why || sending === message.id}
              onClick={async () => {
                setSending(message.id)
                back()
                await book.sendNow(id, message)
                setSending(undefined)
              }}
            >
              <ArrowUp size={15} />
            </button>
            <button
              aria-label="Edit"
              title="Edit"
              onClick={() => {
                book.change(id, message)
                input.current?.focus({ preventScroll: true })
              }}
            >
              <Pencil size={14} />
            </button>
            <button
              aria-label="Remove"
              title="Remove"
              onClick={() => {
                book.unqueue(id, message.id)
                back()
              }}
            >
              <X size={15} />
            </button>
          </li>
        )
      })}
    </ul>
  )
}
