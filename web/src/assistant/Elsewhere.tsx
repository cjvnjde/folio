import { Popover } from '@base-ui/react/popover'
import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { BackCloses } from '../ui/BackCloses'
import { useSmoothWidth } from '../ui/useSmoothWidth'
import { standalone } from '../vault/projects'
import { label } from '../vault/titles'
import type { Book, ChatElsewhere } from './run/book'
import { chatOf, chatTitle } from './state/ownChat'
import { chatPending, talk, type PageState } from './state/pageState'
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
  return top && <Label {...{ book, options, chats, top }} />
}

function Label({
  book,
  options,
  chats,
  top,
}: Omit<Props, 'shown'> & { chats: ChatElsewhere[]; top: ChatElsewhere }) {
  const page = useSyncExternalStore(book.subscribe, () => book.get(top.key))
  const [listed, list] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const works = top.is === 'works'
  const working = chats.filter(({ is }) => is === 'works')
  // It must not open again by itself with the next work.
  if (listed && !working.length) list(false)
  const pending = top.is === 'news' ? undefined : chatPending(page, top.chat)
  const failed = !!page.errors[top.chat] || page.failed.some((run) => talk(run) === top.chat)
  const name = noteOf(top.key, options) ?? chatTitle(page, top.chat)
  useSmoothWidth(button, `${pending ? doing(pending) : ''} ${name}`)
  function go({ key, chat }: ChatElsewhere) {
    list(false)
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
      <Popover.Portal>
        <Popover.Positioner className="ai-menu-anchor" align="end" sideOffset={5} collisionPadding={8}>
          <Popover.Popup
            className="menu ai-work-card"
            aria-label="What the assistant does"
            // Who only looks may be writing.
            initialFocus={(way) => way === 'keyboard'}
            finalFocus={(way) => way === 'keyboard'}
          >
            {working.map((chat) => (
              <AtWork key={chat.chat} {...{ book, options, chat }} go={() => go(chat)} />
            ))}
            <BackCloses />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** One of the chats where it works: the way there, and what it did so far. */
function AtWork({
  book,
  options,
  chat: { key, chat },
  go,
}: Omit<Props, 'shown'> & { chat: ChatElsewhere; go: () => void }) {
  const page: PageState = useSyncExternalStore(book.subscribe, () => book.get(key))
  const pending = chatPending(page, chat)
  const note = noteOf(key, options)
  return (
    <section>
      <button className="ai-work-chat" title="Go to the chat" onClick={go}>
        <span>{chatTitle(page, chat)}</span>
        {note && <small>{note}</small>}
      </button>
      {pending && <WorkList pending={pending} entries={options.vault.entries} />}
    </section>
  )
}
