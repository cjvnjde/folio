import type { RefObject } from 'react'
import { Maximize2, Minimize2, Minus, PanelBottom, PanelRight, PictureInPicture2, X } from 'lucide-react'
import { noteName } from '../vault/paths'
import { focusWithoutKeyboard } from './focusWithoutKeyboard'
import { ModelMenus } from './ModelMenus'
import { NoteChats } from './NoteChats'
import { chatTitle } from './ownChat'
import { chatPending, conversation, type Pending } from './pageState'
import type { Surface } from './types'
import { Step, WorkLine } from './Work'

interface Props extends Surface {
  input: RefObject<HTMLElement | null>
  docked: boolean
  /** Goes to the conversation. Only while something new waits in it. */
  read?: () => void
  /** What the assistant is doing. Only while its conversation does not show. */
  work?: { pending: Pending; listed: boolean; list: (open: boolean) => void; openChat: () => void }
  /** Only for an open floating chat, which can take more of the page. */
  size?: { large: boolean; toggle: () => void }
  expand: (value: boolean) => void
  move?: (beside: boolean) => void
  onMenu: (open: boolean) => void
  close: () => void
}

/** The chat's title, the page's other chats, the model that answers, and where the chat shows. */
export function ChatHeader(props: Props) {
  const { book, page, doc, options, input, docked, read, work, size, expand, move, onMenu, close } = props
  const { id } = doc
  const chat = conversation(page)
  const pending = chatPending(page)
  const title = docked && !chat && !pending ? 'Chat' : chatTitle(page) || noteName(doc.path)
  const menu = {
    // The field is right below the floating title, and a list would cover it.
    side: docked ? ('bottom' as const) : ('top' as const),
    refocus: () => focusWithoutKeyboard(input.current),
    onOpenChange: onMenu,
  }
  const resize = size?.large ? 'Shrink chat' : 'Expand chat'
  // A small screen has one place for the conversation, the others two to choose from.
  const place = docked
    ? move && { label: 'Open chat over the note', Icon: PictureInPicture2, go: () => move(false) }
    : move
      ? { label: 'Open chat in right panel', Icon: PanelRight, go: () => move(true) }
      : { label: 'Open chat', Icon: PanelBottom, go: () => expand(true) }
  return (
    <div className={work ? 'ai-header is-working' : 'ai-header'}>
      {work ? (
        <>
          <WorkLine {...work} />
          <Step pending={work.pending} />
        </>
      ) : read ? (
        <button
          className="ai-menu-trigger"
          title="Show answer"
          // Once the conversation is open, the menu is here again. It opens with the press too.
          onMouseDown={(event) => {
            event.preventDefault()
            read()
          }}
        >
          <span className="ai-unread" role="img" aria-label="New answer" />
          <span>{title}</span>
        </button>
      ) : (
        <NoteChats
          {...{ book, page, doc, options, title, menu }}
          open={(chat) => {
            if (!chat || chat !== page.conversationId) book.selectChat(id, chat)
            expand(!!chat)
          }}
        />
      )}
      <ModelMenus {...{ book, page, doc, options, menu }} />
      {size && (
        <button
          title={resize}
          aria-label={resize}
          onMouseDown={(event) => event.preventDefault()}
          onClick={size.toggle}
        >
          {size.large ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
        </button>
      )}
      {place && (
        <button title={place.label} aria-label={place.label} onClick={place.go}>
          <place.Icon size={17} />
        </button>
      )}
      <button
        title="Minimize chat"
        aria-label="Minimize chat"
        onClick={() => {
          options.setMinimized(true)
          close()
        }}
      >
        <Minus size={17} />
      </button>
      {docked && (
        <button title="Close chat" aria-label="Close chat" onClick={close}>
          <X size={17} />
        </button>
      )}
    </div>
  )
}
