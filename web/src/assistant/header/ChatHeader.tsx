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
import { Segments } from '../../ui/Segments'
import { label } from '../../vault/titles'
import { ChatOptions } from './ChatOptions'
import { FolderContextMenu } from './FolderContextMenu'
import { focusWithoutKeyboard } from '../field/focusWithoutKeyboard'
import { modelInUse } from '../state/models'
import { ModelMenus } from './ModelMenus'
import { NoteChats } from './NoteChats'
import { chatOf, chatTitle, folderOf } from '../state/ownChat'
import { useFreshChat } from '../state/freshChat'
import { chatPending, conversation, type Pending } from '../state/pageState'
import type { Surface } from '../state/types'
import { Step, WorkLine } from '../answer/Work'

interface Props extends Surface {
  input: RefObject<HTMLElement | null>
  docked: boolean
  /** Goes to the conversation. Only while something new waits in it. */
  read?: () => void
  /** What the assistant is doing. Only while its conversation does not show. */
  work?: { pending: Pending; listed: boolean; list: (open: boolean) => void; openChat: () => void }
  /** Opens the chat on its own page. */
  maximize?: () => void
  expand: (value: boolean) => void
  /** Returns focus to the prompt once a header menu closes, when appropriate. */
  refocus?: () => void
  move?: (beside: boolean) => void
  onMenu: (open: boolean) => void
  minimize: () => void
  close: () => void
}

type Place = [label: string, Icon: LucideIcon, go: () => void]
type Mode = { label: string; Icon: LucideIcon; active: boolean; go?: () => void }

/**
 * What stands above every chat: its title with what can be done with it, the model that answers,
 * and where the chat shows. On the whole page its title sits in the top bar's breadcrumbs and its
 * controls sit in the pill on the right.
 */
export function ChatHeader(props: Props) {
  const { book, page, doc, options, input, docked, read, work, maximize, expand, refocus, move, onMenu } =
    props
  const { own, beside, maximizeChat } = options
  const { id } = doc
  const folder = folderOf(id, options.vault.entries)
  const pending = chatPending(page)
  const named = chatTitle(page)
  const empty = !named && !conversation(page) && !pending
  const title = named || 'New chat'
  const menu = {
    // The field is right below the floating title, and a list would cover it.
    side: docked ? ('bottom' as const) : ('top' as const),
    refocus: refocus ?? (() => focusWithoutKeyboard(input.current)),
    onOpenChange: onMenu,
  }
  const apart = own ?? beside
  const [freshChat, setFreshChat] = useFreshChat(!apart && !folder ? id : '')

  let modes: Mode[] = []
  let actions: Place[] = []
  if (own) {
    const ownModes: (Mode | false | undefined)[] = [
      own.goOver && {
        label: 'Open chat over the note',
        Icon: PictureInPicture2,
        active: false,
        go: own.goOver,
      },
      own.goBeside && {
        label: 'Open chat in right panel',
        Icon: PanelRight,
        active: false,
        go: own.goBeside,
      },
      (own.goOver || own.goBeside) && {
        label: 'Give the chat the whole page',
        Icon: Maximize2,
        active: true,
      },
    ]
    modes = ownModes.filter((mode): mode is Mode => !!mode)
  } else if (move) {
    // Its place can be at the right while something else, or nothing, is open there.
    const over = !docked && !options.chatBeside
    const noteModes: (Mode | false | undefined)[] = [
      {
        label: 'Open chat over the note',
        Icon: PictureInPicture2,
        active: over,
        go: over ? () => expand(true) : () => move(false),
      },
      {
        label: 'Open chat in right panel',
        Icon: PanelRight,
        active: docked,
        go: docked ? undefined : () => move(true),
      },
      maximize && {
        label: 'Give the chat the whole page',
        Icon: Maximize2,
        active: false,
        go: maximize,
      },
    ]
    modes = noteModes.filter((mode): mode is Mode => !!mode)
    actions = [['Minimize chat', Minus, props.minimize]]
  } else if (docked) {
    if (maximize) {
      modes = [
        { label: 'Open chat in right panel', Icon: PanelRight, active: true },
        { label: 'Give the chat the whole page', Icon: Maximize2, active: false, go: maximize },
      ]
    }
    actions = [['Close chat', X, props.close]]
  } else {
    actions = [
      ...(maximize ? [['Give the chat the whole page', Maximize2, maximize] as Place] : []),
      ['Open chat', maximizeChat ? PanelRight : PanelBottom, () => expand(true)],
      ['Minimize chat', Minus, props.minimize],
    ]
  }

  const titleNode = work ? (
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
        {...{ book, page, doc, options, title, empty, menu }}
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
      {...{ book, page, doc, options, title, empty, menu }}
      fresh={!apart ? { on: freshChat, set: setFreshChat } : undefined}
      open={(chat) => {
        if (!chat || chat !== page.conversationId) book.selectChat(id, chat)
        expand(!!chat)
      }}
    />
  )

  const place = modes.find(({ active }) => active)
  const layoutSwitch = modes.length > 1 && (
    <Segments
      label="Chat layout"
      fits
      value={place?.label}
      options={modes.map(({ label, Icon }) => [
        label,
        <Icon key={label} />,
        { title: label, 'aria-label': label },
      ])}
      onChange={(next) => modes.find(({ label }) => label === next)!.go?.()}
      // A folded chat opens.
      onAgain={place?.go}
    />
  )

  const modelMenu = <ModelMenus {...{ book, page, doc, options, menu }} />
  const hasModel = options.session.ai.configured && !!modelInUse(options, page.drafts.prompt).model

  if (own) {
    return (
      <>
        {own.crumb && createPortal(titleNode, own.crumb)}
        {own.tools &&
          (hasModel || layoutSwitch) &&
          createPortal(
            <>
              {modelMenu}
              {hasModel && layoutSwitch && <span className="ai-header-sep" aria-hidden="true" />}
              {layoutSwitch}
            </>,
            own.tools,
          )}
      </>
    )
  }

  return (
    <div className={work ? 'ai-header is-working' : 'ai-header'}>
      {titleNode}
      {modelMenu}
      {layoutSwitch}
      {actions.map(([text, Icon, go]) => (
        <Button key={text} label={text} Icon={Icon} go={go} />
      ))}
    </div>
  )
}

function Button({ label, Icon, go }: { label: string; Icon: LucideIcon; go: () => void }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={go}>
      <Icon size={17} />
    </button>
  )
}
