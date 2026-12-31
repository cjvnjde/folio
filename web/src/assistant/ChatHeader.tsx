import type { RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  ChevronRight,
  Maximize2,
  Minus,
  PanelBottom,
  PanelRight,
  PictureInPicture2,
  X,
  type LucideIcon,
} from 'lucide-react'
import { noteName } from '../vault/paths'
import { label } from '../vault/titles'
import { ChatOptions } from './ChatOptions'
import { ContextIndicator } from './ContextIndicator'
import { FolderContextMenu } from './FolderContextMenu'
import { focusWithoutKeyboard } from './focusWithoutKeyboard'
import { ModelMenus } from './ModelMenus'
import { NoteChats } from './NoteChats'
import { chatOf, chatTitle, folderOf } from './ownChat'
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
  /** Only while the conversation shows. */
  maximize?: () => void
  expand: (value: boolean) => void
  move?: (beside: boolean) => void
  onMenu: (open: boolean) => void
  minimize: () => void
  close: () => void
}

type Place = [label: string, Icon: LucideIcon, go: () => void]

/**
 * What stands above every chat: its title with what can be done with it, the model that answers, and
 * where the chat shows. On the whole page it is in the bar above that.
 */
export function ChatHeader(props: Props) {
  const { book, page, doc, options, input, docked, read, work, maximize, expand, move, onMenu } = props
  const { own, beside, maximizeChat } = options
  const { id } = doc
  const folder = folderOf(id, options.vault.entries)
  const pending = chatPending(page)
  const title = folder
    ? chatTitle(page) || 'New chat'
    : docked && !conversation(page) && !pending
      ? 'Chat'
      : chatTitle(page) || noteName(doc.path)
  const menu = {
    // The field is right below the floating title, and a list would cover it.
    side: docked ? ('bottom' as const) : ('top' as const),
    refocus: () => focusWithoutKeyboard(input.current),
    onOpenChange: onMenu,
  }
  const apart = own ?? beside
  const places: (Place | false | undefined)[] = own
    ? [own.goBeside && ['Open chat beside the note', PanelRight, own.goBeside]]
    : [
        maximize && ['Give the chat the whole page', Maximize2, maximize],
        // Over the note is only the place of its own chats. A small screen has one place for all.
        docked
          ? move && ['Open chat over the note', PictureInPicture2, () => move(false)]
          : move
            ? ['Open chat in right panel', PanelRight, () => move(true)]
            : ['Open chat', maximizeChat ? PanelRight : PanelBottom, () => expand(true)],
        ['Minimize chat', Minus, props.minimize],
        docked && ['Close chat', X, props.close],
      ]
  const header = (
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
      ) : apart && chatOf(id) ? (
        <ChatOptions {...{ book, page, doc, options, menu }} chat={apart} />
      ) : folder ? (
        <div className="ai-folder-crumb">
          <FolderContextMenu {...{ folder, options, menu }} />
          <ChevronRight size={13} className="ai-crumb-sep" aria-hidden="true" />
          <NoteChats
            {...{ book, page, doc, options, title, menu }}
            label={`Chats in ${label(folder)}`}
            open={(chat) => {
              if (!chat) {
                if (apart) return apart.create()
                book.selectChat(id)
                expand(false)
                return
              }
              if (chat !== page.conversationId) book.selectChat(id, chat)
              expand(true)
            }}
          />
        </div>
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
      <ContextIndicator {...{ book, page, doc, options, menu }} />
      {places.map(
        (place) => place && <Button key={place[0]} label={place[0]} Icon={place[1]} go={place[2]} />,
      )}
    </div>
  )
  if (!own) return header
  return own.bar && createPortal(header, own.bar)
}

function Button({ label, Icon, go }: { label: string; Icon: LucideIcon; go: () => void }) {
  return (
    <button title={label} aria-label={label} onClick={go}>
      <Icon size={17} />
    </button>
  )
}
