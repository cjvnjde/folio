import { Popover } from '@base-ui/react/popover'
import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { PopoverPopup } from '../ui/PopoverPopup'
import { useSmoothWidth } from '../ui/useSmoothWidth'
import { standalone } from '../vault/projects'
import { label } from '../vault/titles'
import type { Book, ChatElsewhere } from './run/book'
import { chatOf, chatTitle } from './state/ownChat'
import { isHidden, questionOf, treeOf, type PageState } from './state/pageState'
import { titleOf } from '../chats/title'
import { doing } from './state/steps'
import type { AssistantProps } from './state/types'
import { Doing, WorkList } from './answer/Work'

type Props = {
  book: Book
  options: AssistantProps
  /** The page whose chat the owner sees: the ID of a note, or the key of a chat without one. */
  shown: string
}

/** The note or folder of a chat. One without either has only its title. */
function noteOf(key: string, { vault }: AssistantProps) {
  const entry = chatOf(key) ? undefined : vault.entries.find(({ id }) => id === key)
  if (!entry) return undefined
  return entry.kind === 'folder' ? label(entry) : standalone(entry).title
}

const pendingOf = ({ running }: PageState, { question }: ChatElsewhere) =>
  running.find(({ user }) => user.id === question)

/** What a chat is called, or the question if it is in a version of the chat that doesn't show. */
function nameOf(page: PageState, { chat, question }: ChatElsewhere) {
  const text = isHidden(page, question, chat) && treeOf(page, chat).textOf(question)
  return text ? titleOf(text) : chatTitle(page, chat)
}

/**
 * The label in the bar above the page while the assistant works in a chat that is not on
 * the page, and until its answer there is read. A click shows what it does, or goes to the chat.
 */
export function Elsewhere({ book, options, shown }: Props) {
  // The book makes new lists each time, and React compares them.
  const state = useSyncExternalStore(book.subscribe, () => JSON.stringify(book.elsewhere(shown)))
  const chats = useMemo(() => JSON.parse(state) as ChatElsewhere[], [state])
  // What waits for the owner comes first.
  const top = (['asks', 'news', 'works'] as const).flatMap((is) => chats.filter((chat) => chat.is === is))[0]
  return top && <Label {...{ book, options, shown, chats, top }} />
}

function Label({ book, options, shown, chats, top }: Props & { chats: ChatElsewhere[]; top: ChatElsewhere }) {
  const page = useSyncExternalStore(book.subscribe, () => book.get(top.key))
  const [listed, list] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const works = top.is === 'works'
  const working = chats.filter(({ is }) => is === 'works')
  // It must not open again by itself with the next work.
  if (listed && !working.length) list(false)
  const pending = top.is === 'news' ? undefined : pendingOf(page, top)
  const failed = !!page.errors[top.chat] || page.failed.some((run) => questionOf(run).id === top.question)
  // Another version of the chat on the page is no other note.
  const isOpen = top.key === shown && top.chat === page.conversationId
  const name = (isOpen ? undefined : noteOf(top.key, options)) ?? nameOf(page, top)
  useSmoothWidth(button, `${pending ? doing(pending) : ''} ${name}`)
  function go({ key, chat, question }: ChatElsewhere) {
    list(false)
    if (isHidden(book.get(key), question, chat)) book.showVersion(key, chat, question)
    const documentId = chatOf(key) ? undefined : key
    const folder = documentId && options.vault.entries.find(({ id }) => id === documentId)?.kind === 'folder'
    options.goToChat({ id: chat, documentId, folder: folder || undefined })
  }
  return (
    <Popover.Root open={listed} onOpenChange={(open) => (open && !works ? go(top) : list(open))}>
      <Popover.Trigger
        ref={button}
        className="ai-elsewhere"
        title={works ? undefined : 'Go to the chat'}
        // The caret stays in the note.
        onMouseDown={(event) => event.preventDefault()}
      >
        {!works && <span className="ai-unread" />}
        {pending ? (
          <Doing pending={pending} />
        ) : (
          <span role="status">{failed ? 'No answer' : 'New answer'}</span>
        )}
        {name && <small>{name}</small>}
      </Popover.Trigger>
      <PopoverPopup
        layer="ai-menu-anchor"
        align="end"
        className="menu ai-work-card"
        label="What the assistant does"
        // Who only looks may be writing.
        initialFocus={(way) => way === 'keyboard'}
        finalFocus={(way) => way === 'keyboard'}
      >
        {working.map((chat) => (
          <AtWork key={chat.chat + chat.question} {...{ book, options, chat }} go={() => go(chat)} />
        ))}
      </PopoverPopup>
    </Popover.Root>
  )
}

/** One of the chats where it works: the way there, and what it did so far. */
function AtWork({ book, options, chat, go }: Omit<Props, 'shown'> & { chat: ChatElsewhere; go: () => void }) {
  const page: PageState = useSyncExternalStore(book.subscribe, () => book.get(chat.key))
  const pending = pendingOf(page, chat)
  const note = noteOf(chat.key, options)
  return (
    <section>
      <button className="ai-work-chat" title="Go to the chat" onClick={go}>
        <span>{nameOf(page, chat)}</span>
        {note && <small>{note}</small>}
      </button>
      {pending && <WorkList pending={pending} entries={options.vault.entries} />}
    </section>
  )
}
